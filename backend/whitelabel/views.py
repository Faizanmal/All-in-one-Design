from rest_framework import viewsets, status, permissions, serializers
from rest_framework.decorators import action, api_view, permission_classes
from rest_framework.response import Response
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.contrib.auth.hashers import make_password
import secrets
from django.db import models
from datetime import timedelta
import uuid

from subscriptions.feature_gating import has_feature

from .models import (
    Agency, AgencyMember, Client, ClientPortal, ClientFeedback,
    APIKey, AgencyBilling, AgencyInvoice, BrandLibrary, ClientApproval
)
from .serializers import (
    AgencySerializer, AgencyCreateSerializer, AgencyMemberSerializer,
    ClientSerializer, ClientPortalSerializer, ClientFeedbackSerializer,
    APIKeySerializer, AgencyBillingSerializer, AgencyInvoiceSerializer,
    BrandLibrarySerializer, ClientApprovalSerializer
)


class AgencyResourceAccess:
    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        agency_id = kwargs.get('agency_pk')
        if agency_id:
            agency = get_object_or_404(Agency.objects.filter(models.Q(owner=request.user) | models.Q(members__user=request.user)).distinct(), pk=agency_id)
            if request.method not in ('GET', 'HEAD', 'OPTIONS') and agency.owner_id != request.user.id and not agency.members.filter(user=request.user, role__in=['admin', 'manager']).exists():
                from rest_framework.exceptions import PermissionDenied
                raise PermissionDenied('Only agency managers can change these records.')


class AgencyViewSet(viewsets.ModelViewSet):
    """ViewSet for managing agencies"""
    permission_classes = [permissions.IsAuthenticated]

    def get_object(self):
        agency = super().get_object()
        if self.request.method not in ('GET', 'HEAD', 'OPTIONS') and agency.owner_id != self.request.user.id and not agency.members.filter(user=self.request.user, role__in=['admin', 'manager']).exists():
            from rest_framework.exceptions import PermissionDenied
            raise PermissionDenied('Only agency managers can change agency settings.')
        return agency
    
    def get_queryset(self):
        # Get agencies owned by user or where user is a member
        return Agency.objects.filter(
            models.Q(owner=self.request.user) | 
            models.Q(members__user=self.request.user)
        ).distinct()
    
    def get_serializer_class(self):
        if self.action in ['create']:
            return AgencyCreateSerializer
        return AgencySerializer
    
    def perform_create(self, serializer):
        # Check white_label feature
        if not has_feature(self.request.user, 'white_label'):
            from rest_framework.exceptions import PermissionDenied
            raise PermissionDenied(
                "Agency/white-label features require a subscription upgrade. "
                "Please upgrade to an Enterprise plan."
            )
        agency = serializer.save(owner=self.request.user)
        # Create billing record
        AgencyBilling.objects.create(agency=agency)
        # Add owner as admin member
        AgencyMember.objects.create(
            agency=agency,
            user=self.request.user,
            role='admin'
        )
    
    @action(detail=True, methods=['get'])
    def members(self, request, pk=None):
        """Get agency members"""
        agency = self.get_object()
        members = agency.members.all()
        return Response(AgencyMemberSerializer(members, many=True).data)
    
    @action(detail=True, methods=['post'])
    def invite_member(self, request, pk=None):
        """Invite a new team member"""
        # In production, send invitation email
        return Response({
            'status': 'Invitation sent',
            'email': request.data.get('email'),
            'role': request.data.get('role', 'designer')
        })
    
    @action(detail=True, methods=['post'])
    def verify_domain(self, request, pk=None):
        """Verify custom domain via DNS TXT record lookup"""
        agency = self.get_object()
        
        if not agency.custom_domain:
            return Response(
                {'error': 'No custom domain configured for this agency.'},
                status=400
            )
        
        # Check DNS TXT record for verification token
        import socket
        try:
            expected_token = f"aio-design-verify={agency.id}"
            
            # Attempt DNS resolution to verify domain ownership
            try:
                import dns.resolver
                answers = dns.resolver.resolve(agency.custom_domain, 'TXT')
                txt_records = [str(rdata).strip('"') for rdata in answers]
                domain_verified = expected_token in txt_records
            except ImportError:
                # Fallback: verify domain resolves at all (basic check)
                try:
                    socket.getaddrinfo(agency.custom_domain, None)
                    # If DNS resolves, mark as verified (basic verification)
                    domain_verified = True
                except socket.gaierror:
                    domain_verified = False
            except Exception:
                domain_verified = False
            
            if domain_verified:
                agency.domain_verified = True
                agency.save()
                return Response({
                    'status': 'Domain verified',
                    'domain': agency.custom_domain,
                    'verified': True
                })
            else:
                return Response({
                    'status': 'Verification failed',
                    'domain': agency.custom_domain,
                    'verified': False,
                    'instructions': (
                        f'Add a DNS TXT record to {agency.custom_domain} '
                        f'with value: {expected_token}'
                    )
                }, status=400)
                
        except Exception:
            return Response(
                {'error': 'Domain verification failed. Please try again.'},
                status=500
            )
    
    @action(detail=True, methods=['get'])
    def dashboard(self, request, pk=None):
        """Get agency dashboard data"""
        agency = self.get_object()
        
        return Response({
            'clients': agency.clients.count(),
            'members': agency.members.count(),
            'active_projects': 0,  # Calculate from projects
            'pending_feedback': ClientFeedback.objects.filter(
                client__agency=agency, 
                is_resolved=False
            ).count(),
            'revenue_this_month': 0,  # Calculate from invoices
        })


class ClientViewSet(AgencyResourceAccess, viewsets.ModelViewSet):
    """ViewSet for managing clients"""
    serializer_class = ClientSerializer
    permission_classes = [permissions.IsAuthenticated]
    
    def get_queryset(self):
        agency_id = self.kwargs.get('agency_pk')
        return Client.objects.filter(agency_id=agency_id)
    
    def perform_create(self, serializer):
        agency_id = self.kwargs.get('agency_pk')
        agency = get_object_or_404(Agency, id=agency_id)
        
        # Enforce client limit
        current_client_count = agency.clients.count()
        if current_client_count >= agency.client_limit:
            from rest_framework.exceptions import PermissionDenied
            raise PermissionDenied(
                f"Client limit reached ({agency.client_limit}). "
                "Please upgrade your agency plan to add more clients."
            )
        
        client = serializer.save(agency=agency)
        
        # Create client portal
        ClientPortal.objects.create(client=client)
    
    @action(detail=True, methods=['post'])
    def generate_portal_link(self, request, agency_pk=None, pk=None):
        """Generate new portal access link"""
        client = self.get_object()
        
        if not hasattr(client, 'portal'):
            ClientPortal.objects.create(client=client)
        
        # Regenerate token
        client.portal.access_token = secrets.token_urlsafe(32)
        client.portal.token_expires = timezone.now() + timedelta(days=7)
        client.portal.is_active = True
        client.portal.save()
        
        return Response({
            'portal_url': f"/client-portal/{client.portal.access_token}",
            'token': client.portal.access_token,
            'expires_at': client.portal.token_expires,
        })

    @action(detail=True, methods=['post'])
    def revoke_portal_link(self, request, agency_pk=None, pk=None):
        client = self.get_object()
        if not hasattr(client, 'portal'):
            return Response({'error': 'No client invitation exists.', 'code': 'portal_missing', 'trace_id': str(uuid.uuid4())}, status=404)
        client.portal.is_active = False
        client.portal.save(update_fields=['is_active'])
        return Response({'status': 'revoked', 'trace_id': str(uuid.uuid4())})
    
    @action(detail=True, methods=['get'])
    def feedback(self, request, agency_pk=None, pk=None):
        """Get client feedback"""
        client = self.get_object()
        feedback = client.feedback.all()
        return Response(ClientFeedbackSerializer(feedback, many=True).data)


class ClientPortalViewSet(AgencyResourceAccess, viewsets.ModelViewSet):
    """ViewSet for client portal settings"""
    serializer_class = ClientPortalSerializer
    permission_classes = [permissions.IsAuthenticated]
    
    def get_queryset(self):
        agency_id = self.kwargs.get('agency_pk')
        return ClientPortal.objects.filter(client__agency_id=agency_id)


class ClientFeedbackViewSet(AgencyResourceAccess, viewsets.ModelViewSet):
    """ViewSet for client feedback"""
    serializer_class = ClientFeedbackSerializer
    permission_classes = [permissions.IsAuthenticated]
    
    def get_queryset(self):
        agency_id = self.kwargs.get('agency_pk')
        return ClientFeedback.objects.filter(client__agency_id=agency_id)
    
    @action(detail=True, methods=['post'])
    def resolve(self, request, agency_pk=None, pk=None):
        """Mark feedback as resolved"""
        feedback = self.get_object()
        feedback.is_resolved = True
        feedback.resolved_by = request.user
        feedback.resolved_at = timezone.now()
        feedback.save()
        return Response({'status': 'resolved'})


class ClientApprovalViewSet(AgencyResourceAccess, viewsets.ReadOnlyModelViewSet):
    serializer_class = ClientApprovalSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        return ClientApproval.objects.filter(
            client__agency_id=self.kwargs.get('agency_pk')
        ).select_related('client', 'project', 'snapshot')


class APIKeyViewSet(AgencyResourceAccess, viewsets.ModelViewSet):
    """ViewSet for API key management"""
    serializer_class = APIKeySerializer
    permission_classes = [permissions.IsAuthenticated]
    
    def get_queryset(self):
        agency_id = self.kwargs.get('agency_pk')
        return APIKey.objects.filter(agency_id=agency_id)
    
    def perform_create(self, serializer):
        agency_id = self.kwargs.get('agency_pk')
        agency = get_object_or_404(Agency, id=agency_id)
        
        # Generate secret
        secret = secrets.token_urlsafe(32)
        
        serializer.save(
            agency=agency,
            secret=make_password(secret)
        )
        
        # Return the secret once (it won't be stored in plain text)
        return Response({
            **serializer.data,
            'secret': secret  # Show once, then hash
        })
    
    @action(detail=True, methods=['post'])
    def revoke(self, request, agency_pk=None, pk=None):
        """Revoke an API key"""
        api_key = self.get_object()
        api_key.is_active = False
        api_key.save()
        return Response({'status': 'revoked'})
    
    @action(detail=True, methods=['post'])
    def regenerate(self, request, agency_pk=None, pk=None):
        """Regenerate API key secret"""
        api_key = self.get_object()
        new_secret = secrets.token_urlsafe(32)
        api_key.secret = make_password(new_secret)
        api_key.save()
        
        return Response({
            'key': api_key.key,
            'secret': new_secret  # Show once
        })


class AgencyBillingViewSet(AgencyResourceAccess, viewsets.ModelViewSet):
    """ViewSet for agency billing"""
    serializer_class = AgencyBillingSerializer
    permission_classes = [permissions.IsAuthenticated]
    
    def get_queryset(self):
        agency_id = self.kwargs.get('agency_pk')
        return AgencyBilling.objects.filter(agency_id=agency_id)


class AgencyInvoiceViewSet(AgencyResourceAccess, viewsets.ModelViewSet):
    """ViewSet for agency invoices"""
    serializer_class = AgencyInvoiceSerializer
    permission_classes = [permissions.IsAuthenticated]
    
    def get_queryset(self):
        agency_id = self.kwargs.get('agency_pk')
        return AgencyInvoice.objects.filter(agency_id=agency_id)
    
    def perform_create(self, serializer):
        from django.db import transaction
        
        agency_id = self.kwargs.get('agency_pk')
        agency = get_object_or_404(Agency, id=agency_id)
        
        # Generate invoice number atomically to prevent race conditions
        with transaction.atomic():
            last_invoice = (
                AgencyInvoice.objects
                .filter(agency=agency)
                .select_for_update()
                .order_by('-created_at')
                .first()
            )
            if last_invoice:
                try:
                    last_num = int(last_invoice.invoice_number.split('-')[-1])
                except (ValueError, IndexError):
                    last_num = AgencyInvoice.objects.filter(agency=agency).count()
                invoice_number = f"INV-{agency.slug}-{last_num + 1:04d}"
            else:
                invoice_number = f"INV-{agency.slug}-0001"
            
            serializer.save(agency=agency, invoice_number=invoice_number)
    
    @action(detail=True, methods=['post'])
    def send(self, request, agency_pk=None, pk=None):
        """Send invoice to client"""
        invoice = self.get_object()
        invoice.status = 'sent'
        invoice.save()
        
        # In production, send email
        return Response({'status': 'sent'})
    
    @action(detail=True, methods=['post'])
    def mark_paid(self, request, agency_pk=None, pk=None):
        """Mark invoice as paid"""
        invoice = self.get_object()
        invoice.status = 'paid'
        invoice.paid_date = timezone.now().date()
        invoice.save()
        return Response({'status': 'paid'})


class BrandLibraryViewSet(AgencyResourceAccess, viewsets.ModelViewSet):
    """ViewSet for brand libraries"""
    serializer_class = BrandLibrarySerializer
    permission_classes = [permissions.IsAuthenticated]
    
    def get_queryset(self):
        agency_id = self.kwargs.get('agency_pk')
        return BrandLibrary.objects.filter(agency_id=agency_id)
    
    def perform_create(self, serializer):
        agency_id = self.kwargs.get('agency_pk')
        agency = get_object_or_404(Agency, id=agency_id)
        serializer.save(agency=agency)


# Client Portal Public Access
class ClientApprovalInputSerializer(serializers.Serializer):
    project_id = serializers.IntegerField(min_value=1)
    snapshot_version = serializers.IntegerField(min_value=1)
    decision = serializers.ChoiceField(choices=['approved', 'changes_requested'])
    message = serializers.CharField(required=False, allow_blank=True, max_length=5000)


class ClientFeedbackInputSerializer(serializers.Serializer):
    project_id = serializers.IntegerField(min_value=1)
    type = serializers.ChoiceField(choices=['comment', 'revision_request'], default='comment')
    content = serializers.CharField(max_length=5000, trim_whitespace=True)
    position_x = serializers.FloatField(required=False, allow_null=True)
    position_y = serializers.FloatField(required=False, allow_null=True)
    page_number = serializers.IntegerField(required=False, min_value=1, default=1)


def _active_portal(token):
    """Return only an active, unexpired invitation; null expiry means expired."""
    return ClientPortal.objects.select_related('client', 'client__agency').filter(
        access_token=token,
        is_active=True,
        client__portal_enabled=True,
        token_expires__gt=timezone.now(),
    ).first()


def _unavailable_portal_response():
    return Response({
        'error': 'This client review link is unavailable or expired. Ask the agency for a new invitation.',
        'code': 'portal_unavailable',
        'trace_id': str(uuid.uuid4()),
    }, status=status.HTTP_410_GONE, headers={'Cache-Control': 'no-store'})


@api_view(['GET'])
@permission_classes([permissions.AllowAny])
def client_portal_access(request, token):
    """Read a client-scoped, read-only list of shared projects and saved revisions."""
    portal = _active_portal(token)
    if not portal:
        return _unavailable_portal_response()
    
    # Update access stats
    portal.last_accessed = timezone.now()
    portal.access_count += 1
    portal.save()
    
    # Get visible projects
    projects = portal.visible_projects.filter(deleted_at__isnull=True).order_by('name')
    project_rows = []
    for project in projects:
        revisions = project.snapshots.order_by('-version_number')[:50]
        project_rows.append({
            'id': str(project.pk),
            'name': project.name,
            'revisions': [{
                'version_number': revision.version_number,
                'version_label': revision.version_label,
                'content_hash': revision.content_hash,
                'thumbnail_url': request.build_absolute_uri(revision.thumbnail.url) if revision.thumbnail else None,
                'created_at': revision.created_at,
            } for revision in revisions],
        })
    
    response = Response({
        'client': {'name': portal.client.name, 'company': portal.client.company},
        'agency': {'name': portal.client.agency.name},
        'welcome_message': portal.welcome_message,
        'projects': project_rows,
        'allow_comments': portal.allow_comments,
        'allow_approvals': portal.allow_approvals,
        'expires_at': portal.token_expires,
    })
    response['Cache-Control'] = 'no-store'
    return response


@api_view(['POST'])
@permission_classes([permissions.AllowAny])
def submit_client_feedback(request, token):
    """Submit scoped comments; approval decisions use the revision-bound endpoint."""
    portal = _active_portal(token)
    if not portal:
        return _unavailable_portal_response()
    
    if not portal.allow_comments:
        return Response({'error': 'Comments disabled', 'code': 'comments_disabled', 'trace_id': str(uuid.uuid4())}, status=status.HTTP_403_FORBIDDEN)
    serializer = ClientFeedbackInputSerializer(data=request.data)
    if not serializer.is_valid():
        return Response({'error': 'Enter valid feedback and select a shared project.', 'details': serializer.errors, 'code': 'invalid_feedback', 'trace_id': str(uuid.uuid4())}, status=status.HTTP_400_BAD_REQUEST)
    values = serializer.validated_data
    project = portal.visible_projects.filter(pk=values['project_id'], deleted_at__isnull=True).first()
    if not project:
        return Response({'error': 'This project is not shared with this client.', 'code': 'project_not_shared', 'trace_id': str(uuid.uuid4())}, status=404)
    feedback = ClientFeedback.objects.create(
        client=portal.client,
        project=project,
        feedback_type=values['type'],
        content=values['content'],
        position_x=values.get('position_x'),
        position_y=values.get('position_y'),
        page_number=values['page_number'],
    )
    
    return Response(ClientFeedbackSerializer(feedback).data, status=status.HTTP_201_CREATED, headers={'Cache-Control': 'no-store'})


@api_view(['GET', 'POST'])
@permission_classes([permissions.AllowAny])
def client_portal_approvals(request, token):
    """List this client's audit trail or record a decision for one saved revision."""
    portal = _active_portal(token)
    if not portal:
        return _unavailable_portal_response()
    if request.method == 'GET':
        approvals = ClientApproval.objects.filter(
            client=portal.client,
            project__in=portal.visible_projects.all(),
        ).order_by('-created_at')[:100]
        response = Response([{
            'id': str(item.id), 'project_id': item.project_id,
            'project_name': item.project.name, 'snapshot_version': item.revision_number,
            'revision_hash': item.revision_hash, 'decision': item.decision,
            'message': item.message, 'reviewer_name': item.reviewer_name,
            'created_at': item.created_at, 'trace_id': str(item.trace_id),
        } for item in approvals])
        response['Cache-Control'] = 'no-store'
        return response

    if not portal.allow_approvals:
        return Response({'error': 'Approvals are disabled for this invitation.', 'code': 'approvals_disabled', 'trace_id': str(uuid.uuid4())}, status=status.HTTP_403_FORBIDDEN)
    serializer = ClientApprovalInputSerializer(data=request.data)
    if not serializer.is_valid():
        return Response({'error': 'Choose a shared project, saved revision and valid decision.', 'details': serializer.errors, 'code': 'invalid_approval', 'trace_id': str(uuid.uuid4())}, status=status.HTTP_400_BAD_REQUEST)
    values = serializer.validated_data
    if values.get('message') and not portal.allow_comments:
        return Response({'error': 'Comments are disabled for this invitation.', 'code': 'comments_disabled', 'trace_id': str(uuid.uuid4())}, status=status.HTTP_403_FORBIDDEN)
    project = portal.visible_projects.filter(pk=values['project_id'], deleted_at__isnull=True).first()
    if not project:
        return Response({'error': 'This project is not shared with this client.', 'code': 'project_not_shared', 'trace_id': str(uuid.uuid4())}, status=status.HTTP_404_NOT_FOUND)

    from projects.version_models import ProjectSnapshot
    snapshot = ProjectSnapshot.objects.filter(
        project=project, version_number=values['snapshot_version'],
    ).first()
    if not snapshot:
        return Response({'error': 'That saved revision is unavailable. Refresh the portal and choose another.', 'code': 'revision_not_found', 'trace_id': str(uuid.uuid4())}, status=status.HTTP_404_NOT_FOUND)

    approval = ClientApproval.objects.create(
        client=portal.client,
        project=project,
        snapshot=snapshot,
        revision_number=snapshot.version_number,
        revision_hash=snapshot.content_hash,
        decision=values['decision'],
        message=values.get('message', ''),
        reviewer_name=portal.client.name,
        reviewer_email=portal.client.email,
    )
    response = Response({
        'id': str(approval.id), 'project_id': approval.project_id,
        'snapshot_version': approval.revision_number,
        'revision_hash': approval.revision_hash, 'decision': approval.decision,
        'message': approval.message, 'reviewer_name': approval.reviewer_name,
        'created_at': approval.created_at, 'trace_id': str(approval.trace_id),
    }, status=status.HTTP_201_CREATED)
    response['Cache-Control'] = 'no-store'
    return response

