from django.contrib import admin
from django.db import transaction
from django.utils import timezone
from .models import (
    TemplateCategory, MarketplaceTemplate, TemplateReview,
    TemplatePurchase, TemplateLicenseGrant, TemplateModerationEvent,
    CreatorProfile, CreatorPayout, TemplateCollection
)


@admin.register(TemplateCategory)
class TemplateCategoryAdmin(admin.ModelAdmin):
    list_display = ['name', 'slug', 'parent', 'order', 'is_featured', 'is_active']
    list_filter = ['is_featured', 'is_active']
    prepopulated_fields = {'slug': ('name',)}


@admin.register(MarketplaceTemplate)
class MarketplaceTemplateAdmin(admin.ModelAdmin):
    list_display = ['title', 'creator', 'category', 'pricing_type', 'price', 'status', 'downloads']
    list_filter = ['status', 'pricing_type', 'is_featured', 'category']
    search_fields = ['title', 'description', 'creator__username']
    prepopulated_fields = {'slug': ('title',)}
    actions = ['approve_templates', 'reject_templates', 'suspend_templates', 'reinstate_templates']
    
    def approve_templates(self, request, queryset):
        self._moderate(request, queryset, 'approved', 'approved', 'Approved through admin moderation.')
    approve_templates.short_description = "Approve selected templates"
    
    def reject_templates(self, request, queryset):
        self._moderate(request, queryset, 'rejected', 'rejected', 'Rejected through admin moderation.')
    reject_templates.short_description = "Reject selected templates"

    def suspend_templates(self, request, queryset):
        self._moderate(request, queryset, 'suspended', 'suspended', 'Taken down through admin moderation.')
    suspend_templates.short_description = "Suspend / take down selected templates"

    def reinstate_templates(self, request, queryset):
        # Reinstatement requires a fresh review instead of going live immediately.
        self._moderate(request, queryset, 'suspended', 'pending', 'Reinstated to pending review.')
    reinstate_templates.short_description = "Return selected templates to review"

    @transaction.atomic
    def _moderate(self, request, queryset, target, action, reason):
        for template in queryset.select_for_update():
            if target == 'approved' and template.status not in ('pending', 'approved'):
                continue
            if target == 'pending' and template.status != 'suspended':
                continue
            previous = template.status
            template.status = target
            if target == 'approved' and not template.published_at:
                template.published_at = timezone.now()
            template.save(update_fields=['status', 'published_at', 'updated_at'])
            TemplateModerationEvent.objects.create(
                template=template,
                template_title_snapshot=template.title,
                moderator=request.user,
                action=action,
                from_status=previous,
                to_status=target,
                reason=reason,
            )


@admin.register(TemplateReview)
class TemplateReviewAdmin(admin.ModelAdmin):
    list_display = ['template', 'user', 'rating', 'is_verified_purchase', 'is_visible', 'created_at']
    list_filter = ['rating', 'is_verified_purchase', 'is_visible']
    search_fields = ['template__title', 'user__username', 'content']


@admin.register(TemplatePurchase)
class TemplatePurchaseAdmin(admin.ModelAdmin):
    list_display = ['template', 'user', 'amount', 'status', 'purchased_at']
    list_filter = ['status', 'purchased_at']
    search_fields = ['template__title', 'user__username']


@admin.register(TemplateLicenseGrant)
class TemplateLicenseGrantAdmin(admin.ModelAdmin):
    list_display = ['template_title_snapshot', 'user', 'license_type_snapshot', 'commercial_use_snapshot', 'created_at']
    list_filter = ['license_type_snapshot', 'commercial_use_snapshot', 'created_at']
    search_fields = ['template_title_snapshot', 'user__username', 'project__name']
    readonly_fields = [field.name for field in TemplateLicenseGrant._meta.fields]


@admin.register(TemplateModerationEvent)
class TemplateModerationEventAdmin(admin.ModelAdmin):
    list_display = ['template_title_snapshot', 'action', 'from_status', 'to_status', 'moderator', 'created_at']
    list_filter = ['action', 'from_status', 'to_status', 'created_at']
    search_fields = ['template_title_snapshot', 'moderator__username', 'reason']
    readonly_fields = [field.name for field in TemplateModerationEvent._meta.fields]


@admin.register(CreatorProfile)
class CreatorProfileAdmin(admin.ModelAdmin):
    list_display = ['display_name', 'user', 'is_verified', 'is_pro', 'total_sales', 'total_earnings']
    list_filter = ['is_verified', 'is_pro']
    search_fields = ['display_name', 'user__username']


@admin.register(CreatorPayout)
class CreatorPayoutAdmin(admin.ModelAdmin):
    list_display = ['creator', 'amount', 'status', 'period_start', 'period_end']
    list_filter = ['status', 'created_at']


@admin.register(TemplateCollection)
class TemplateCollectionAdmin(admin.ModelAdmin):
    list_display = ['name', 'slug', 'is_featured', 'is_active']
    list_filter = ['is_featured', 'is_active']
    prepopulated_fields = {'slug': ('name',)}

