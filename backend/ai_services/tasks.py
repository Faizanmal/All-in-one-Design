"""
AI Service Background Tasks
"""
from celery import shared_task
from django.contrib.auth.models import User
from django.utils import timezone
import logging
import uuid

logger = logging.getLogger('ai_services')


def _result_with_job_reference(result, trace_id, request_id):
    """Add observability references without changing the existing design shape."""
    payload = dict(result) if isinstance(result, dict) else {'result': result}
    payload.setdefault('trace_id', str(trace_id))
    payload.setdefault('request_id', request_id)
    return payload


@shared_task(bind=True, max_retries=3)
def generate_layout_async(self, user_id, prompt, design_type):
    """
    Generate layout asynchronously
    This allows long-running AI generations without blocking the API
    """
    from subscriptions.quota_service import QuotaService
    from subscriptions.abuse_limits import abuse_limits_enabled

    user = User.objects.get(id=user_id)
    quota = QuotaService(user)
    slot = False
    idem = f"celery-layout-{self.request.id or user_id}"
    trace_id = uuid.uuid5(uuid.NAMESPACE_URL, f"all-in-one-design:ai-layout:{self.request.id}") if self.request.id else uuid.uuid4()
    from ai_services.models import AIGenerationRequest
    ai_request, _ = AIGenerationRequest.objects.get_or_create(
        trace_id=trace_id,
        defaults={
            'user': user,
            'request_type': 'layout',
            'prompt': prompt,
            'parameters': {'design_type': design_type, 'background_task': True},
            'status': 'pending',
            'model_used': 'enhanced_generation_engine_v1',
        },
    )
    if ai_request.user_id != user.id:
        # A deterministic task ID must never attach to another account's request.
        raise PermissionError('AI task trace is already associated with a different account.')
    if ai_request.status == 'completed':
        return _result_with_job_reference(ai_request.result, ai_request.trace_id, ai_request.pk)
    ai_request.status = 'processing'
    ai_request.error_message = ''
    ai_request.completed_at = None
    ai_request.save(update_fields=['status', 'error_message', 'completed_at'])
    try:
        if abuse_limits_enabled():
            if not quota.acquire_concurrency_slot('ai'):
                raise RuntimeError('concurrency_exceeded')
            slot = True
            reserved = quota.reserve_credits('layout_generation', idempotency_key=idem)
            if not reserved.get('ok'):
                ai_request.status = 'failed'
                ai_request.error_message = reserved.get('message') or 'AI usage limit reached. Review your plan or retry later.'
                ai_request.result = None
                ai_request.completed_at = timezone.now()
                ai_request.save(update_fields=['status', 'error_message', 'result', 'completed_at'])
                return {
                    'error': 'quota_exceeded',
                    'message': reserved.get('message'),
                    'retryable': False,
                    'trace_id': str(trace_id),
                    'request_id': ai_request.pk,
                }

        from ai_services.services import AIDesignService
        service = AIDesignService()
        result = service.generate_layout_from_prompt(
            prompt=prompt,
            design_type=design_type,
            user=user,
            request_record=ai_request,
        )
        if (result.get('metadata') or {}).get('status') == 'fallback':
            ai_request.status = 'failed'
            ai_request.error_message = (result.get('metadata') or {}).get('message') or 'AI generation is unavailable. Retry, or continue editing manually.'
            ai_request.result = result
            ai_request.completed_at = timezone.now()
            ai_request.save(update_fields=['status', 'error_message', 'result', 'completed_at'])
            if abuse_limits_enabled():
                quota.refund_credits(idem, reason='AI provider fallback')
            fallback = _result_with_job_reference(result, trace_id, ai_request.pk)
            fallback['error'] = 'ai_generation_unavailable'
            fallback['message'] = 'AI generation could not finish. Retry, or continue editing manually. If it keeps failing, share this trace ID with support.'
            fallback['retryable'] = True
            return fallback
        if abuse_limits_enabled():
            quota.settle_credits(idem, success=True)
        ai_request.status = 'completed'
        ai_request.result = result
        ai_request.error_message = ''
        ai_request.completed_at = timezone.now()
        ai_request.save(update_fields=['status', 'result', 'error_message', 'completed_at'])
        logger.info('Async layout generated user_id=%s trace_id=%s', user.id, trace_id)
        return _result_with_job_reference(result, trace_id, ai_request.pk)

    except Exception as exc:
        exhausted = self.request.retries >= self.max_retries
        if abuse_limits_enabled() and exhausted:
            try:
                quota.refund_credits(idem, reason=str(exc)[:200])
            except Exception:
                logger.exception('AI quota refund failed task_id=%s trace_id=%s', self.request.id, trace_id)
        ai_request.status = 'failed' if exhausted else 'pending'
        ai_request.error_message = (
            'AI generation failed after automatic retries. Retry, or continue editing manually. '
            'If it keeps failing, share this trace ID with support.'
            if exhausted else 'AI provider did not complete this attempt; automatic retry is queued.'
        )
        if exhausted:
            ai_request.completed_at = timezone.now()
        ai_request.save(update_fields=['status', 'error_message', 'completed_at'])
        logger.exception('Async layout failed user_id=%s task_id=%s trace_id=%s exhausted=%s', user.id, self.request.id, trace_id, exhausted)
        if exhausted:
            raise
        raise self.retry(exc=exc, countdown=60)
    finally:
        if slot:
            quota.release_concurrency_slot('ai')


@shared_task(bind=True, max_retries=3)
def generate_image_async(self, user_id, prompt, size='1024x1024'):
    """Generate image asynchronously using DALL-E"""
    try:
        from ai_services.services import AIImageService
        
        user = User.objects.get(id=user_id)
        service = AIImageService()
        
        result = service.generate_image(prompt, size)
        
        logger.info(f'Async image generated for user {user.username}')
        return result
        
    except Exception as exc:
        logger.error(f'Failed to generate image: {exc}')
        raise self.retry(exc=exc, countdown=60)


@shared_task(bind=True)
def optimize_ai_prompts(self):
    """Analyze and optimize AI prompt templates based on success rates"""
    try:
        from ai_services.models import AIGenerationRequest, AIPromptTemplate
        
        # Analyze successful vs failed requests
        for template in AIPromptTemplate.objects.filter(is_active=True):
            requests = AIGenerationRequest.objects.filter(
                prompt__icontains=template.name[:20]  # Simple matching
            )
            
            total = requests.count()
            if total > 10:  # Only optimize templates with sufficient data
                success_rate = requests.filter(status='completed').count() / total
                
                # Update success rate
                template.metadata['success_rate'] = round(success_rate, 2)
                template.metadata['total_uses'] = total
                template.save()
        
        logger.info('AI prompt optimization completed')
        return {'status': 'success'}
        
    except Exception as exc:
        logger.error(f'Failed to optimize prompts: {exc}')
        return {'status': 'error', 'message': str(exc)}


@shared_task(bind=True, max_retries=2)
def batch_process_ai_requests(self, request_ids):
    """
    Process multiple AI requests in batch
    Useful for template generation or bulk operations
    """
    try:
        from ai_services.models import AIGenerationRequest
        from ai_services.services import AIDesignService
        
        service = AIDesignService()
        results = []
        
        for request_id in request_ids:
            try:
                request = AIGenerationRequest.objects.get(id=request_id)
                
                if request.request_type == 'layout':
                    service.generate_layout_from_prompt(
                        prompt=request.prompt,
                        design_type=request.parameters.get('design_type', 'ui_ux'),
                        user=request.user
                    )
                    results.append({'id': request_id, 'status': 'success'})
                    
            except Exception as e:
                logger.error(f'Failed to process request {request_id}: {e}')
                results.append({'id': request_id, 'status': 'error', 'error': str(e)})
        
        return {'status': 'success', 'results': results}
        
    except Exception as exc:
        logger.error(f'Batch processing failed: {exc}')
        raise self.retry(exc=exc, countdown=120)
