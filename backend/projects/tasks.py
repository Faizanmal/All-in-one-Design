"""
Celery tasks for background export processing
"""
from celery import shared_task
from django.db import transaction
from django.utils import timezone
from django.core.files.base import ContentFile
from .models import ExportJob, Project
from .export_service import ExportService
from notifications.signals import create_notification
import logging
import uuid
import zipfile

logger = logging.getLogger(__name__)


def _batch_export_artifact_name(export_job):
    """Return a stable storage key so worker redelivery can adopt an orphaned ZIP."""
    created = export_job.created_at or timezone.now()
    return f"exports/{created:%Y/%m/%d}/batch_export_{export_job.pk}.zip"


def _is_valid_zip(storage, name):
    try:
        with storage.open(name, 'rb') as artifact:
            with zipfile.ZipFile(artifact) as archive:
                return archive.testzip() is None
    except (OSError, zipfile.BadZipFile, KeyError):
        return False


def _notify_export_ready(user, job_id, count, file_size, format):
    try:
        create_notification(
            user=user,
            notification_type='export_ready',
            title='Export Complete',
            message=f'Your batch export of {count} projects is ready to download.',
            metadata={'export_job_id': job_id, 'file_size': file_size, 'format': format},
        )
    except Exception:
        # Notification delivery must not make a completed export run again.
        logger.exception('Export notification failed job=%s', job_id)


@shared_task(bind=True, max_retries=3, acks_late=True, reject_on_worker_lost=True)
def process_batch_export(self, export_job_id):
    """
    Process batch export job in background
    
    Args:
        export_job_id: ExportJob ID
    """
    trace_id = str(uuid.uuid4())
    try:
        with transaction.atomic():
            # Holding the row lock through rendering serializes duplicate deliveries
            # on the production database. A killed worker rolls back the status update.
            export_job = ExportJob.objects.select_for_update().select_related('user').get(id=export_job_id)
            storage = export_job.output_file.storage
            if export_job.status == 'completed' and export_job.output_file:
                if storage.exists(export_job.output_file.name):
                    return {'success': True, 'idempotent_replay': True, 'file_size': export_job.file_size}
                export_job.output_file.name = ''
                export_job.file_size = 0

            from .object_access import can as project_can
            projects = list(export_job.projects.all())
            if not projects or any(not project_can(export_job.user, project, 'export') for project in projects):
                export_job.status = 'failed'
                export_job.error_message = 'This export is no longer available. Check workspace access or contact support.'
                export_job.error_details = {
                    'code': 'workspace_access_revoked' if projects else 'empty_export',
                    'trace_id': trace_id,
                    'retryable': False,
                }
                export_job.completed_at = timezone.now()
                export_job.save(update_fields=['status', 'error_message', 'error_details', 'completed_at'])
                logger.warning('Export job denied or empty job=%s trace_id=%s', export_job_id, trace_id)
                return {'success': False, 'code': export_job.error_details['code'], 'trace_id': trace_id}

            artifact_name = _batch_export_artifact_name(export_job)
            # A worker can die after durable storage write but before DB commit.
            # Adopt a valid deterministic artifact rather than rendering/writing again.
            if storage.exists(artifact_name) and _is_valid_zip(storage, artifact_name):
                export_job.output_file.name = artifact_name
                export_job.file_size = storage.size(artifact_name)
                export_job.total_projects = len(projects)
                export_job.completed_projects = len(projects)
                export_job.status = 'completed'
                export_job.completed_at = timezone.now()
                export_job.error_message = ''
                export_job.error_details = {}
                export_job.save()
                transaction.on_commit(lambda: _notify_export_ready(
                    export_job.user, export_job.pk, len(projects), export_job.file_size, export_job.format,
                ))
                return {'success': True, 'recovered_artifact': True, 'file_size': export_job.file_size}
            if storage.exists(artifact_name):
                storage.delete(artifact_name)

            export_job.status = 'processing'
            export_job.started_at = export_job.started_at or timezone.now()
            export_job.total_projects = len(projects)
            export_job.error_message = ''
            export_job.error_details = {}
            export_job.save(update_fields=['status', 'started_at', 'total_projects', 'error_message', 'error_details', 'output_file', 'file_size'])

            zip_bytes = ExportService.export_batch(projects, export_job.format)
            if not zip_bytes:
                raise ValueError('Export renderer produced an empty artifact.')
            saved_name = storage.save(artifact_name, ContentFile(zip_bytes))
            export_job.output_file.name = saved_name
            export_job.file_size = len(zip_bytes)
            export_job.completed_projects = len(projects)
            export_job.failed_projects = 0
            export_job.status = 'completed'
            export_job.completed_at = timezone.now()
            export_job.error_message = ''
            export_job.error_details = {}
            export_job.save()
            transaction.on_commit(lambda: _notify_export_ready(
                export_job.user, export_job.pk, len(projects), export_job.file_size, export_job.format,
            ))
            logger.info('Export job completed job=%s trace_id=%s', export_job_id, trace_id)
            return {'success': True, 'file_size': export_job.file_size}
    except ExportJob.DoesNotExist:
        logger.error('Export job not found job=%s trace_id=%s', export_job_id, trace_id)
        raise
    except Exception as exc:
        exhausted = self.request.retries >= self.max_retries
        safe_message = (
            'Export failed after automatic retries. Retry the job or contact support with its trace ID.'
            if exhausted else 'Export is retrying after a temporary processing error.'
        )
        try:
            with transaction.atomic():
                failed_job = ExportJob.objects.select_for_update().get(pk=export_job_id)
                if failed_job.status != 'completed':
                    failed_job.status = 'failed' if exhausted else 'pending'
                    failed_job.error_message = safe_message
                    failed_job.error_details = {
                        'code': 'export_failed',
                        'trace_id': failed_job.error_details.get('trace_id', trace_id),
                        'retryable': not exhausted,
                        'attempt': self.request.retries + 1,
                    }
                    if exhausted:
                        failed_job.completed_at = timezone.now()
                    failed_job.save(update_fields=['status', 'error_message', 'error_details', 'completed_at'])
        except ExportJob.DoesNotExist:
            logger.exception('Export failure could not be recorded job=%s trace_id=%s', export_job_id, trace_id)
        logger.exception('Export processing failed job=%s trace_id=%s retry=%s', export_job_id, trace_id, not exhausted)
        if exhausted:
            raise
        raise self.retry(countdown=60, exc=exc)


def enqueue_batch_export(export_job_id):
    """Queue an already-committed export; make broker failures visible and retryable."""
    try:
        return process_batch_export.delay(export_job_id)
    except Exception:
        trace_id = str(uuid.uuid4())
        ExportJob.objects.filter(pk=export_job_id, status='pending').update(
            status='failed',
            error_message='The export could not be queued. Retry the job or contact support with its trace ID.',
            error_details={
                'code': 'export_queue_unavailable',
                'trace_id': trace_id,
                'retryable': True,
            },
            completed_at=timezone.now(),
        )
        logger.exception('Export enqueue failed job=%s trace_id=%s', export_job_id, trace_id)
        return None


@shared_task
def process_single_export(project_id, format, template_id=None, requester_id=None):
    """
    Export a single project
    
    Args:
        project_id: Project ID
        format: Export format
        template_id: Optional ExportTemplate ID
    """
    try:
        project = Project.objects.get(id=project_id)
        from .object_access import can as project_can
        if requester_id is None:
            if project.workspace_id:
                return {'success': False, 'code': 'requester_required'}
            requester = project.user
        else:
            from django.contrib.auth import get_user_model
            requester = get_user_model().objects.filter(pk=requester_id, is_active=True).first()
        if requester is None or not project_can(requester, project, 'export'):
            return {'success': False, 'code': 'workspace_access_revoked'}
        design_data = project.design_data
        
        if template_id:
            from .models import ExportTemplate
            template = ExportTemplate.objects.get(id=template_id, user=requester)
            template_data = {
                'format': template.format,
                'quality': template.quality,
                'optimize': template.optimize,
                'include_metadata': template.include_metadata,
                'compression': template.compression,
                'dimensions': {
                    'width': template.width,
                    'height': template.height,
                    'scale': template.scale
                },
                'options': template.format_options
            }
            template_obj = ExportService.create_export_template(template.name, template_data)
            export_bytes = ExportService.export_with_template(design_data, template_obj)
            
            # Update template use count
            template.use_count += 1
            template.save()
        else:
            # Export without template
            if format == 'svg':
                content = ExportService.export_to_svg(design_data)
                export_bytes = content.encode('utf-8')
            elif format == 'pdf':
                export_bytes = ExportService.export_to_pdf(
                    design_data,
                    project.canvas_width,
                    project.canvas_height
                )
            elif format == 'png':
                export_bytes = ExportService.export_to_png(
                    design_data,
                    project.canvas_width,
                    project.canvas_height
                )
            elif format == 'figma':
                import json
                content = ExportService.export_to_figma_json(design_data)
                export_bytes = json.dumps(content, indent=2).encode('utf-8')
            else:
                raise ValueError(f"Unsupported format: {format}")
        
        # Send notification
        create_notification(
            user=requester,
            notification_type='export_ready',
            title='Export Complete',
            message=f'Your export of "{project.name}" is ready.',
            metadata={
                'project_id': project.id,
                'format': format,
                'size': len(export_bytes)
            }
        )
        
        logger.info(f"Project {project_id} exported successfully to {format}")
        return {'success': True, 'size': len(export_bytes)}
        
    except Project.DoesNotExist:
        logger.error(f"Project {project_id} not found")
        return {'success': False, 'error': 'Project not found'}
    except Exception as e:
        logger.error(f"Error exporting project {project_id}: {str(e)}")
        return {'success': False, 'error': str(e)}


@shared_task
def cleanup_old_exports():
    """
    Clean up old export files (older than 7 days)
    """
    from datetime import timedelta
    
    cutoff_date = timezone.now() - timedelta(days=7)
    old_jobs = ExportJob.objects.filter(
        created_at__lt=cutoff_date,
        status='completed'
    )
    
    deleted_count = 0
    for job in old_jobs:
        if job.output_file:
            try:
                job.output_file.delete()
                deleted_count += 1
            except Exception as e:
                logger.error(f"Error deleting file for job {job.id}: {str(e)}")
    
    logger.info(f"Cleaned up {deleted_count} old export files")
    return {'deleted': deleted_count}


@shared_task
def optimize_svg_file(project_id):
    """
    Optimize SVG export for a project
    
    Args:
        project_id: Project ID
    """
    try:
        project = Project.objects.get(id=project_id)
        design_data = project.design_data
        
        # Export to SVG
        svg_content = ExportService.export_to_svg(design_data)
        
        # Optimize
        optimized_svg = ExportService.optimize_svg(svg_content)
        
        # Calculate size reduction
        original_size = len(svg_content.encode('utf-8'))
        optimized_size = len(optimized_svg.encode('utf-8'))
        reduction = ((original_size - optimized_size) / original_size) * 100
        
        logger.info(f"Optimized SVG for project {project_id}, reduced by {reduction:.2f}%")
        
        return {
            'success': True,
            'original_size': original_size,
            'optimized_size': optimized_size,
            'reduction_percentage': reduction
        }
        
    except Project.DoesNotExist:
        logger.error(f"Project {project_id} not found")
        return {'success': False, 'error': 'Project not found'}
    except Exception as e:
        logger.error(f"Error optimizing SVG for project {project_id}: {str(e)}")
        return {'success': False, 'error': str(e)}


@shared_task
def auto_save_version(project_id, user_id=None):
    """
    Create an automatic version snapshot for a project.
    Called periodically or on significant changes.
    
    Args:
        project_id: Project ID
        user_id: Optional user ID who triggered the save
    """
    from django.contrib.auth.models import User
    from .models import ProjectVersion
    
    try:
        project = Project.objects.get(id=project_id)
        
        if not project.design_data:
            return {'success': False, 'error': 'No design data to version'}
        
        # Check if latest version has same data (skip duplicate saves)
        latest_version = project.versions.first()
        if latest_version and latest_version.design_data == project.design_data:
            logger.info(f"Skipping auto-save for project {project_id} - no changes")
            return {'success': True, 'skipped': True, 'reason': 'no_changes'}
        
        next_version = (latest_version.version_number + 1) if latest_version else 1
        
        # Cap versions at 100, delete oldest beyond that
        version_count = project.versions.count()
        if version_count >= 100:
            oldest_versions = project.versions.order_by('version_number')[:version_count - 99]
            for v in oldest_versions:
                v.delete()
        
        user = None
        if user_id:
            try:
                user = User.objects.get(id=user_id)
            except User.DoesNotExist:
                pass
        
        ProjectVersion.objects.create(
            project=project,
            version_number=next_version,
            design_data=project.design_data,
            created_by=user
        )
        
        logger.info(f"Auto-saved version {next_version} for project {project_id}")
        return {
            'success': True,
            'version_number': next_version,
            'project_id': project_id
        }
        
    except Project.DoesNotExist:
        logger.error(f"Project {project_id} not found for auto-save")
        return {'success': False, 'error': 'Project not found'}
    except Exception as e:
        logger.error(f"Error auto-saving project {project_id}: {str(e)}")
        return {'success': False, 'error': str(e)}


@shared_task
def cleanup_inactive_projects():
    """
    Clean up draft projects that haven't been updated in 90 days
    and have no design data. Sends warning notifications 7 days before.
    """
    from datetime import timedelta
    
    warning_cutoff = timezone.now() - timedelta(days=83)  # 7 days before deletion
    delete_cutoff = timezone.now() - timedelta(days=90)
    
    # Warn about projects approaching deletion
    warning_projects = Project.objects.filter(
        updated_at__lt=warning_cutoff,
        updated_at__gte=delete_cutoff,
        design_data={},
    )
    
    warned_count = 0
    for project in warning_projects:
        try:
            create_notification(
                user=project.user,
                notification_type='warning',
                title='Project Cleanup Warning',
                message=f'Your empty project "{project.name}" will be removed in 7 days. '
                        f'Open it to keep it.',
                metadata={'project_id': project.id}
            )
            warned_count += 1
        except Exception as e:
            logger.error(f"Error sending cleanup warning for project {project.id}: {str(e)}")
    
    # Delete truly inactive empty projects
    old_empty = Project.objects.filter(
        updated_at__lt=delete_cutoff,
        design_data={},
    )
    deleted_count = old_empty.count()
    old_empty.delete()
    
    logger.info(f"Cleanup: warned {warned_count}, deleted {deleted_count} empty projects")
    return {'warned': warned_count, 'deleted': deleted_count}


@shared_task
def generate_project_thumbnail(project_id):
    """
    Generate a thumbnail image for a project (for dashboard previews).
    
    Args:
        project_id: Project ID
    """
    try:
        project = Project.objects.get(id=project_id)
        
        if not project.design_data:
            return {'success': False, 'error': 'No design data'}
        
        # Generate a small PNG thumbnail
        thumbnail_bytes = ExportService.export_to_png(
            project.design_data,
            width=400,
            height=300
        )
        
        # Save thumbnail
        # (filename not needed)
        
        # Store as project metadata
        project.design_data.setdefault('_meta', {})
        project.design_data['_meta']['thumbnail_size'] = len(thumbnail_bytes)
        project.design_data['_meta']['thumbnail_generated_at'] = timezone.now().isoformat()
        project.save(update_fields=['design_data'])
        
        logger.info(f"Generated thumbnail for project {project_id}")
        return {'success': True, 'size': len(thumbnail_bytes)}
        
    except Project.DoesNotExist:
        logger.error(f"Project {project_id} not found")
        return {'success': False, 'error': 'Project not found'}
    except Exception as e:
        logger.error(f"Error generating thumbnail for project {project_id}: {str(e)}")
        return {'success': False, 'error': str(e)}
