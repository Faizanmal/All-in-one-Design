"""
API Views for Subscription Management
"""
import stripe
import re
from urllib.parse import urlsplit
from rest_framework import viewsets, status
from rest_framework.decorators import api_view, permission_classes, action
from rest_framework.response import Response
from rest_framework.permissions import IsAuthenticated, IsAdminUser
from django.conf import settings
from django.utils import timezone
from datetime import timedelta

from .models import (
    SubscriptionTier, Subscription, Invoice, Coupon, CouponUsage
)
from .coupon_serializers import (
    CouponSerializer, CouponUsageSerializer
)
from .stripe_service import StripeService
import logging

logger = logging.getLogger('subscriptions')

# Initialize Stripe
stripe.api_key = getattr(settings, 'STRIPE_SECRET_KEY', None)


@api_view(['POST'])
@permission_classes([IsAuthenticated])
def create_checkout_session(request):
    """
    Create a Stripe Checkout session for subscription.
    """
    tier_slug = request.data.get('tier')
    billing_period = request.data.get('billing_period', 'monthly')
    idempotency_key = request.headers.get('Idempotency-Key') or request.data.get('idempotency_key', '')
    if billing_period not in ('monthly', 'yearly'):
        return Response({'code': 'invalid_billing_period', 'error': 'Choose monthly or yearly billing.'}, status=status.HTTP_400_BAD_REQUEST)
    if not isinstance(idempotency_key, str) or not re.fullmatch(r'[A-Za-z0-9_.:-]{8,255}', idempotency_key):
        return Response({'code': 'idempotency_key_required', 'error': 'A valid Idempotency-Key is required.'}, status=status.HTTP_400_BAD_REQUEST)
    frontend = urlsplit(settings.FRONTEND_URL)
    success_url = f"{settings.FRONTEND_URL.rstrip('/')}/subscription/success"
    cancel_url = f"{settings.FRONTEND_URL.rstrip('/')}/subscription/cancel"
    for supplied_name in ('success_url', 'cancel_url'):
        supplied = request.data.get(supplied_name)
        if supplied:
            parsed = urlsplit(supplied)
            if (parsed.scheme, parsed.netloc) != (frontend.scheme, frontend.netloc):
                return Response({'code': 'invalid_return_url', 'error': 'Return URLs must stay on the configured application origin.'}, status=status.HTTP_400_BAD_REQUEST)
            if supplied_name == 'success_url':
                success_url = supplied
            else:
                cancel_url = supplied
    
    if not stripe.api_key:
        return Response(
            {'error': 'Payment processing not configured'},
            status=status.HTTP_503_SERVICE_UNAVAILABLE
        )
    
    try:
        tier = SubscriptionTier.objects.get(slug=tier_slug, is_active=True)
    except SubscriptionTier.DoesNotExist:
        return Response(
            {'error': 'Invalid subscription tier'},
            status=status.HTTP_400_BAD_REQUEST
        )
    
    # Get the appropriate Stripe price ID
    price_id = tier.stripe_price_id_yearly if billing_period == 'yearly' else tier.stripe_price_id_monthly
    
    if not price_id:
        return Response(
            {'error': 'Subscription tier not configured for payments'},
            status=status.HTTP_400_BAD_REQUEST
        )

    existing_subscription = Subscription.objects.filter(user=request.user).first()
    if existing_subscription and existing_subscription.is_active() and existing_subscription.stripe_subscription_id:
        return Response(
            {'code': 'subscription_exists', 'error': 'Use the billing portal or plan update action for an active subscription.'},
            status=status.HTTP_409_CONFLICT,
        )
    
    # Get or create Stripe customer
    user = request.user
    try:
        subscription = Subscription.objects.get(user=user)
        customer_id = subscription.stripe_customer_id
    except Subscription.DoesNotExist:
        customer_id = None
    
    if not customer_id:
        customer_id = StripeService.create_customer(
            email=user.email,
            name=f"{user.first_name} {user.last_name}".strip() or user.username,
            metadata={'user_id': str(user.id)},
            idempotency_key=f'customer-user-{user.id}',
        )
    
    if not customer_id:
        return Response(
            {'error': 'Failed to create customer'},
            status=status.HTTP_500_INTERNAL_SERVER_ERROR
        )
    
    # Create checkout session
    result = StripeService.create_checkout_session(
        customer_id=customer_id,
        price_id=price_id,
        success_url=success_url + '?session_id={CHECKOUT_SESSION_ID}',
        cancel_url=cancel_url,
        metadata={
            'user_id': str(user.id),
            'tier_slug': tier_slug,
            'billing_period': billing_period,
        },
        idempotency_key=idempotency_key,
    )
    
    if not result:
        return Response(
            {'error': 'Failed to create checkout session'},
            status=status.HTTP_500_INTERNAL_SERVER_ERROR
        )
    
    logger.info(f"Checkout session created for user {user.id}")
    return Response(result)


@api_view(['POST'])
@permission_classes([IsAuthenticated])
def create_billing_portal(request):
    """
    Create a Stripe Billing Portal session for managing subscription.
    """
    return_url = request.data.get('return_url', f"{settings.FRONTEND_URL}/subscription")
    
    if not stripe.api_key:
        return Response(
            {'error': 'Payment processing not configured'},
            status=status.HTTP_503_SERVICE_UNAVAILABLE
        )
    
    try:
        subscription = Subscription.objects.get(user=request.user)
    except Subscription.DoesNotExist:
        return Response(
            {'error': 'No active subscription'},
            status=status.HTTP_404_NOT_FOUND
        )
    
    if not subscription.stripe_customer_id:
        return Response(
            {'error': 'No payment method on file'},
            status=status.HTTP_400_BAD_REQUEST
        )
    
    portal_url = StripeService.create_billing_portal_session(
        customer_id=subscription.stripe_customer_id,
        return_url=return_url,
    )
    
    if not portal_url:
        return Response(
            {'error': 'Failed to create billing portal'},
            status=status.HTTP_500_INTERNAL_SERVER_ERROR
        )
    
    return Response({'url': portal_url})


class SubscriptionTierViewSet(viewsets.ReadOnlyModelViewSet):
    """ViewSet for subscription tiers"""
    queryset = SubscriptionTier.objects.filter(is_active=True).order_by('sort_order')
    permission_classes = []  # Public endpoint
    
    def get_serializer_class(self):
        from rest_framework import serializers
        
        class SubscriptionTierSerializer(serializers.ModelSerializer):
            features = serializers.SerializerMethodField()
            
            class Meta:
                model = SubscriptionTier
                fields = [
                    'id', 'name', 'slug', 'description',
                    'price_monthly', 'price_yearly',
                    'max_projects', 'max_ai_requests_per_month',
                    'max_storage_mb', 'max_collaborators_per_project',
                    'features', 'is_featured'
                ]
            
            def get_features(self, obj):
                features = []
                if obj.max_projects == -1:
                    features.append('Unlimited projects')
                else:
                    features.append(f'{obj.max_projects} projects')
                
                if obj.max_ai_requests_per_month == -1:
                    features.append('Unlimited AI requests')
                else:
                    features.append(f'{obj.max_ai_requests_per_month} AI requests/month')
                
                if obj.max_storage_mb == -1:
                    features.append('Unlimited storage')
                else:
                    features.append(f'{obj.max_storage_mb} MB storage')
                
                if obj.max_collaborators_per_project == -1:
                    features.append('Unlimited collaborators')
                else:
                    features.append(f'{obj.max_collaborators_per_project} collaborators/project')
                
                return features
        
        return SubscriptionTierSerializer


class SubscriptionViewSet(viewsets.ReadOnlyModelViewSet):
    """ViewSet for managing subscriptions"""
    permission_classes = [IsAuthenticated]
    
    def get_serializer_class(self):
        from rest_framework import serializers
        
        class SubscriptionSerializer(serializers.ModelSerializer):
            tier_name = serializers.CharField(source='tier.name', read_only=True)
            tier_slug = serializers.CharField(source='tier.slug', read_only=True)
            current_period_start = serializers.DateTimeField(source='start_date', read_only=True)
            current_period_end = serializers.DateTimeField(source='next_billing_date', read_only=True, allow_null=True)
            cancel_at_period_end = serializers.SerializerMethodField()

            def get_cancel_at_period_end(self, obj):
                return not obj.auto_renew and bool(obj.end_date and obj.end_date > timezone.now())
            
            class Meta:
                model = Subscription
                fields = [
                    'id', 'tier', 'tier_name', 'status', 'billing_period',
                    'tier_slug', 'current_period_start', 'current_period_end', 'cancel_at_period_end',
                    'start_date', 'end_date', 'trial_end_date', 
                    'next_billing_date', 'cancelled_at',
                    'stripe_customer_id', 'stripe_subscription_id',
                    'auto_renew', 'created_at', 'updated_at'
                ]
                read_only_fields = [
                    'stripe_customer_id', 'stripe_subscription_id',
                    'created_at', 'updated_at'
                ]
        
        return SubscriptionSerializer
    
    def get_queryset(self):
        return Subscription.objects.filter(user=self.request.user)
    
    @action(detail=False, methods=['get'])
    def current(self, request):
        """Get current user's subscription"""
        try:
            subscription = Subscription.objects.get(user=request.user)
            serializer = self.get_serializer(subscription)
            return Response(serializer.data)
        except Subscription.DoesNotExist:
            return Response(
                {'error': 'No active subscription'},
                status=status.HTTP_404_NOT_FOUND
            )
    
    @action(detail=False, methods=['get'])
    def usage(self, request):
        """Get subscription usage statistics"""
        try:
            subscription = Subscription.objects.get(user=request.user)
            
            # Calculate usage
            from projects.models import Project
            from assets.models import Asset
            from analytics.models import AIUsageMetrics
            from teams.models import TeamMembership
            from django.db.models import Sum
            
            projects_used = Project.objects.filter(user=request.user).count()
            storage_used = Asset.objects.filter(user=request.user).aggregate(
                total=Sum('file_size')
            )['total'] or 0
            
            # AI requests this month
            first_day = timezone.now().replace(day=1, hour=0, minute=0, second=0)
            ai_requests_used = AIUsageMetrics.objects.filter(
                user=request.user,
                timestamp__gte=first_day
            ).count()
            
            team_members_used = TeamMembership.objects.filter(
                team__owner=request.user
            ).count()
            
            return Response({
                'projects_used': projects_used,
                'projects_limit': subscription.tier.max_projects,
                'storage_used': storage_used,
                'storage_limit': subscription.tier.max_storage_mb * 1024 * 1024,
                'ai_requests_used': ai_requests_used,
                'ai_requests_limit': subscription.tier.max_ai_requests_per_month,
                'team_members_used': team_members_used,
                'team_members_limit': subscription.tier.max_collaborators_per_project,
            })
        except Subscription.DoesNotExist:
            return Response(
                {'error': 'No active subscription'},
                status=status.HTTP_404_NOT_FOUND
            )
    
    @action(detail=False, methods=['post'])
    def subscribe(self, request):
        """Create a free entitlement only; paid entitlements come from verified Stripe webhooks."""
        tier_slug = request.data.get('tier')
        billing_period = request.data.get('billing_period', 'monthly')
        coupon_code = request.data.get('coupon_code')
        
        try:
            tier = SubscriptionTier.objects.get(slug=tier_slug, is_active=True)
        except SubscriptionTier.DoesNotExist:
            return Response(
                {'error': 'Invalid subscription tier'},
                status=status.HTTP_400_BAD_REQUEST
            )
        
        # Check if user already has a subscription
        if Subscription.objects.filter(user=request.user).exists():
            return Response(
                {'error': 'User already has a subscription'},
                status=status.HTTP_409_CONFLICT
            )

        if tier.price_monthly > 0 or tier.price_yearly > 0:
            return Response(
                {'code': 'checkout_required', 'error': 'Paid plans must be activated through Stripe Checkout.'},
                status=status.HTTP_409_CONFLICT,
            )
        
        # Calculate billing dates
        start_date = timezone.now()
        if billing_period == 'yearly':
            next_billing = start_date + timedelta(days=365)
        else:
            next_billing = start_date + timedelta(days=30)
        
        # Create subscription
        subscription = Subscription.objects.create(
            user=request.user,
            tier=tier,
            status='active',
            billing_period=billing_period,
            start_date=start_date,
            next_billing_date=next_billing
        )
        
        # Apply coupon if provided
        if coupon_code:
            try:
                coupon = Coupon.objects.get(code=coupon_code, is_active=True)
                if coupon.is_valid_for_user(request.user, tier):
                    CouponUsage.objects.create(
                        coupon=coupon,
                        user=request.user,
                        subscription=subscription
                    )
            except Coupon.DoesNotExist:
                pass
        
        serializer = self.get_serializer(subscription)
        return Response(serializer.data, status=status.HTTP_201_CREATED)
    
    @action(detail=False, methods=['patch'])
    def update_subscription(self, request):
        """Request a Stripe plan change; verified subscription.updated events change entitlements."""
        try:
            subscription = Subscription.objects.get(user=request.user)
            tier_slug = request.data.get('tier')
            billing_period = request.data.get('billing_period', subscription.billing_period)
            if not tier_slug or billing_period not in ('monthly', 'yearly'):
                return Response({'code': 'invalid_plan', 'error': 'A plan and valid billing period are required.'}, status=status.HTTP_400_BAD_REQUEST)
            tier = SubscriptionTier.objects.get(slug=tier_slug, is_active=True)
            price_id = tier.stripe_price_id_yearly if billing_period == 'yearly' else tier.stripe_price_id_monthly
            if not subscription.stripe_subscription_id or not price_id:
                return Response({'code': 'checkout_required', 'error': 'This subscription cannot be changed in place; use Stripe Checkout or configure the Stripe price.'}, status=status.HTTP_409_CONFLICT)
            if subscription.status not in ('active', 'trial'):
                return Response({'code': 'subscription_inactive', 'error': 'Only an active subscription can change plans.'}, status=status.HTTP_409_CONFLICT)
            if tier.pk == subscription.tier_id and billing_period == subscription.billing_period:
                return Response(self.get_serializer(subscription).data)
            idempotency_key = request.headers.get('Idempotency-Key', '')
            if not isinstance(idempotency_key, str) or not re.fullmatch(r'[A-Za-z0-9_.:-]{8,255}', idempotency_key):
                return Response({'code': 'idempotency_key_required', 'error': 'A valid Idempotency-Key is required.'}, status=status.HTTP_400_BAD_REQUEST)
            if not StripeService.change_subscription_price(subscription.stripe_subscription_id, price_id, idempotency_key=idempotency_key):
                return Response({'code': 'stripe_update_failed', 'error': 'Stripe could not update this subscription. Retry or use the billing portal.'}, status=status.HTTP_502_BAD_GATEWAY)
            serializer = self.get_serializer(subscription)
            return Response({'subscription': serializer.data, 'status': 'pending_provider_confirmation'}, status=status.HTTP_202_ACCEPTED)
        except Subscription.DoesNotExist:
            return Response(
                {'error': 'No active subscription'},
                status=status.HTTP_404_NOT_FOUND
            )
        except SubscriptionTier.DoesNotExist:
            return Response({'code': 'invalid_tier', 'error': 'Choose an available subscription tier.'}, status=status.HTTP_400_BAD_REQUEST)
    
    @action(detail=False, methods=['post'])
    def cancel(self, request):
        """Cancel at period end by default; reflect the provider state only after success."""
        immediate = request.data.get('immediate', False)
        if not isinstance(immediate, bool):
            return Response({'code': 'invalid_cancel_option', 'error': 'immediate must be true or false.'}, status=status.HTTP_400_BAD_REQUEST)
        
        try:
            subscription = Subscription.objects.get(user=request.user)
            if subscription.stripe_subscription_id:
                if not StripeService.cancel_subscription(subscription.stripe_subscription_id, cancel_at_period_end=not immediate):
                    return Response({'code': 'stripe_cancel_failed', 'error': 'Stripe could not update cancellation. Your current plan remains active.'}, status=status.HTTP_502_BAD_GATEWAY)
            subscription.cancelled_at = timezone.now()
            subscription.auto_renew = False
            if immediate:
                subscription.status = 'cancelled'
                subscription.end_date = timezone.now()
            else:
                subscription.end_date = subscription.next_billing_date
            
            subscription.save()
            
            serializer = self.get_serializer(subscription)
            return Response(serializer.data)
        except Subscription.DoesNotExist:
            return Response(
                {'error': 'No active subscription'},
                status=status.HTTP_404_NOT_FOUND
            )
    
    @action(detail=False, methods=['post'])
    def resume(self, request):
        """Resume a cancelled subscription"""
        try:
            subscription = Subscription.objects.get(user=request.user)
            if subscription.auto_renew:
                return Response(self.get_serializer(subscription).data)
            if subscription.end_date and subscription.end_date <= timezone.now():
                return Response({'code': 'subscription_period_ended', 'error': 'This subscription period has ended. Start a new checkout to subscribe again.'}, status=status.HTTP_409_CONFLICT)
            if subscription.stripe_subscription_id and not StripeService.resume_subscription(subscription.stripe_subscription_id):
                return Response({'code': 'stripe_resume_failed', 'error': 'Stripe could not resume this subscription.'}, status=status.HTTP_502_BAD_GATEWAY)
            subscription.auto_renew = True
            subscription.cancelled_at = None
            subscription.end_date = None
            subscription.save()
            
            serializer = self.get_serializer(subscription)
            return Response(serializer.data)
        except Subscription.DoesNotExist:
            return Response(
                {'error': 'No active subscription'},
                status=status.HTTP_404_NOT_FOUND
            )


class CouponViewSet(viewsets.ModelViewSet):
    """ViewSet for managing coupons"""
    serializer_class = CouponSerializer
    
    def get_permissions(self):
        if self.action in ['list', 'retrieve']:
            return [IsAuthenticated()]
        return [IsAdminUser()]
    
    def get_queryset(self):
        if self.request.user.is_staff:
            return Coupon.objects.all()
        return Coupon.objects.filter(is_active=True)
    
    @action(detail=False, methods=['post'])
    def validate(self, request):
        """Validate a coupon code"""
        code = request.data.get('code') or request.query_params.get('code')
        tier_slug = request.data.get('tier') or request.query_params.get('tier')
        
        try:
            coupon = Coupon.objects.get(code=code, is_active=True)
            
            # Check if valid for user
            if tier_slug:
                tier = SubscriptionTier.objects.get(slug=tier_slug)
                valid = coupon.is_valid_for_user(request.user, tier)
            else:
                valid = coupon.is_valid_for_user(request.user)
            
            if valid:
                # Calculate discount
                if tier_slug:
                    tier = SubscriptionTier.objects.get(slug=tier_slug)
                    price = tier.price_monthly
                    if coupon.discount_type == 'percentage':
                        discount = price * (coupon.discount_value / 100)
                    else:
                        discount = coupon.discount_value
                else:
                    discount = coupon.discount_value
                
                return Response({
                    'valid': True,
                    'coupon': CouponSerializer(coupon).data,
                    'discount_amount': discount
                })
            else:
                return Response({
                    'valid': False,
                    'error': 'Coupon not valid for this user or tier'
                })
        except Coupon.DoesNotExist:
            return Response({
                'valid': False,
                'error': 'Invalid coupon code'
            })
        except SubscriptionTier.DoesNotExist:
            return Response({
                'valid': False,
                'error': 'Invalid subscription tier'
            })
    
    @action(detail=True, methods=['get'])
    def usage(self, request, pk=None):
        """Get coupon usage history"""
        coupon = self.get_object()
        usages = CouponUsage.objects.filter(coupon=coupon)
        serializer = CouponUsageSerializer(usages, many=True)
        return Response(serializer.data)


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def billing_history(request):
    """Get billing history for user"""
    invoices = Invoice.objects.filter(subscription__user=request.user).order_by('-created_at')
    
    from rest_framework import serializers
    
    class InvoiceSerializer(serializers.ModelSerializer):
        class Meta:
            model = Invoice
            fields = '__all__'
    
    serializer = InvoiceSerializer(invoices, many=True)
    return Response(serializer.data)


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def my_usage(request):
    """
    Get current user's usage summary and limits.
    Returns tier info, usage counts, and feature flags.
    """
    from .business_rules import BusinessRules
    summary = BusinessRules.get_usage_summary(request.user)
    return Response(summary)
