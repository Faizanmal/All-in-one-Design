"use client";

 

import React, { useState, useMemo, useRef } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Search, Layout, FileImage, Palette, Sparkles,
  Heart, Eye, Star, Filter, X, Crown, Loader2, ArrowRight, Download,
} from 'lucide-react';
import { useQuery, useMutation } from '@tanstack/react-query';
import apiClient from '@/lib/api';
import { getErrorTraceId } from '@/lib/api-error';
import { toast } from 'sonner';
import { MainHeader } from '@/components/layout/MainHeader';

interface Template {
  id: number;
  title: string;
  slug: string;
  description: string;
  short_description: string;
  category: { id: number; name: string; slug: string } | null;
  tags: string[];
  thumbnail: string;
  preview_images: string[];
  pricing_type: 'free' | 'paid' | 'subscription';
  price: string;
  sale_price: string | null;
  downloads: number;
  views: number;
  favorites: number;
  average_rating: string;
  rating_count: number;
  is_featured: boolean;
  is_editors_choice: boolean;
  canvas_width: number;
  canvas_height: number;
  creator: number | null;
  creator_name: string;
  is_purchased: boolean;
  license_type: 'standard' | 'personal' | 'commercial' | 'extended';
  commercial_use: boolean;
}

// Color palettes for template card backgrounds
const gradients = [
  'from-blue-500/20 to-purple-500/20',
  'from-emerald-500/20 to-teal-500/20',
  'from-orange-500/20 to-red-500/20',
  'from-pink-500/20 to-rose-500/20',
  'from-indigo-500/20 to-blue-500/20',
  'from-yellow-500/20 to-amber-500/20',
  'from-violet-500/20 to-fuchsia-500/20',
  'from-cyan-500/20 to-sky-500/20',
  'from-lime-500/20 to-green-500/20',
];

export default function TemplatesPage() {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [sortBy, setSortBy] = useState<string>('popular');
  const [previewTemplate, setPreviewTemplate] = useState<Template | null>(null);
  const [templateUseError, setTemplateUseError] = useState('');
  const [failedTemplateId, setFailedTemplateId] = useState<number | null>(null);
  const [templateUseTraceId, setTemplateUseTraceId] = useState<string>();
  const router = useRouter();
  const copyRequestKeys = useRef(new Map<number, string>());

  const getCopyRequestKey = (templateId: number) => {
    let key = copyRequestKeys.current.get(templateId);
    if (!key) {
      key = typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `template-use-${templateId}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      copyRequestKeys.current.set(templateId, key);
    }
    return key;
  };

  // Fetch templates from marketplace API
  const { data: templatesData, isLoading, error, refetch } = useQuery({
    queryKey: ['marketplace-templates', selectedCategory, sortBy],
    queryFn: async () => {
      const params: Record<string, string> = {};
        if (selectedCategory !== 'all') params.category = selectedCategory;
        if (sortBy === 'popular') params.ordering = '-downloads';
        else if (sortBy === 'newest') params.ordering = '-created_at';
        else if (sortBy === 'rating') params.ordering = '-average_rating';
        const response = await apiClient.get('/v1/marketplace/templates/', { params });
        const results = response.data?.results ?? response.data ?? [];
        if (!Array.isArray(results)) throw new Error('Marketplace returned an invalid template list. Retry or use the built-in starter.');
        return results.map((value: unknown) => {
          if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw new Error('Marketplace returned an invalid template. Retry or use the built-in starter.');
          }
          const template = value as Partial<Template>;
          return {
            ...template,
            tags: Array.isArray(template.tags)
              ? template.tags.filter((tag): tag is string => typeof tag === 'string')
              : [],
          } as Template;
        });

    },
    staleTime: 1000 * 60 * 5,
  });

  const templates: Template[] = templatesData || [];

  const filteredTemplates = useMemo(() => {
    return templates.filter((t) => {
      const matchSearch = !searchQuery || 
        t.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
        t.short_description?.toLowerCase().includes(searchQuery.toLowerCase()) ||
        t.tags.some(tag => tag.toLowerCase().includes(searchQuery.toLowerCase()));

      const matchCat = selectedCategory === 'all' ||
        t.category?.slug === selectedCategory ||
        (selectedCategory === 'featured' && t.is_featured);

      return matchSearch && matchCat;
    });
  }, [templates, searchQuery, selectedCategory]);

  // Use template
  const useTemplateMutation = useMutation({
    mutationFn: async (templateId: number) => {
      const template = templates.find(item => item.id === templateId);
      if (!template) throw new Error('Template is no longer available. Refresh and retry.');
      const response = await apiClient.post(
        `/v1/marketplace/templates/${template.slug}/use/`,
        undefined,
        { headers: { 'Idempotency-Key': getCopyRequestKey(template.id) } },
      );
      return response.data;
    },
    onSuccess: (data, templateId) => {
      setTemplateUseError('');
      setFailedTemplateId(null);
      setTemplateUseTraceId(undefined);
      copyRequestKeys.current.delete(templateId);
      toast.success('Project created from template!');
      router.push(`/editor?project=${data.project_id || data.id}`);
    },
    onError: (error: unknown, templateId: number) => {
      const status = (error as { response?: { status?: number } })?.response?.status;
      setFailedTemplateId(templateId);
      setTemplateUseTraceId(getErrorTraceId(error));
      setTemplateUseError(status === 403
        ? 'You do not have permission to copy this template. Check access or try the built-in starter.'
        : 'Could not create an editable copy. Check your connection and retry, or use the built-in starter.');
      toast.error('Failed to create project from template');
    },
  });

  const handleUseTemplate = (template: Template) => {
    setTemplateUseError('');
    useTemplateMutation.mutate(template.id);
  };

  const retryTemplateUse = () => {
    setTemplateUseTraceId(undefined);
    const failedTemplate = templates.find((template) => template.id === failedTemplateId);
    if (failedTemplate) handleUseTemplate(failedTemplate);
    else void refetch();
  };

  const getCategoryIcon = (slug: string | undefined) => {
    switch (slug) {
      case 'ui_ux': return <Layout className="h-5 w-5" />;
      case 'graphic': return <FileImage className="h-5 w-5" />;
      case 'logo': return <Palette className="h-5 w-5" />;
      default: return <Sparkles className="h-5 w-5" />;
    }
  };

  const formatNumber = (n: number) => {
    if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
    return n.toString();
  };

  return (
    <div className="min-h-screen bg-background">
      <MainHeader />
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <section aria-label="First design starter" className="mb-6 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-primary/20 bg-primary/5 p-5">
          <div>
            <h2 className="font-semibold">New here? Start with an editable design</h2>
            <p className="text-sm text-muted-foreground">The built-in starter works without marketplace access or an AI key.</p>
          </div>
          <Button asChild><Link href="/editor?starter=first-edit">Open the starter</Link></Button>
        </section>
        {error && <div role="alert" className="mb-4 rounded-lg border p-4"><p>Unable to load marketplace templates.</p>{getErrorTraceId(error) && <p className="mt-1 text-xs">Trace ID: <code>{getErrorTraceId(error)}</code></p>}<Button variant="outline" onClick={() => void refetch()}>Retry loading templates</Button><p className="mt-2 text-sm">You can still use the built-in starter above.</p></div>}
        {templateUseError && <div role="alert" className="mb-4 rounded-lg border border-destructive p-4"><p>{templateUseError}</p>{templateUseTraceId && <p className="mt-1 text-xs">Trace ID: <code>{templateUseTraceId}</code></p>}<div className="mt-3 flex gap-2"><Button variant="outline" onClick={retryTemplateUse} disabled={useTemplateMutation.isPending}>Retry template copy</Button><Button variant="link" asChild><Link href="/editor?starter=first-edit">Use the built-in starter</Link></Button></div></div>}
        {useTemplateMutation.isPending && <p role="status" aria-live="polite" className="mb-4">Creating an editable project copy…</p>}
        {/* Hero */}
        <div className="mb-8 text-center">
          <h1 className="text-4xl font-bold mb-3">
            Template Gallery
          </h1>
          <p className="text-lg text-muted-foreground max-w-2xl mx-auto">
            Start with an editable template and customize it to match your brand. New designs can be published as the gallery grows.
          </p>
        </div>

        {/* Search + Filters */}
        <div className="mb-8 space-y-4">
          <div className="flex gap-3">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-5 w-5 text-muted-foreground" />
              <Input
                placeholder="Search templates by name, tag, or keyword..."
                className="pl-10 h-12"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              {searchQuery && (
                <button
                  className="absolute right-3 top-1/2 -translate-y-1/2"
                  onClick={() => setSearchQuery('')}
                >
                  <X className="h-4 w-4 text-muted-foreground hover:text-foreground" />
                </button>
              )}
            </div>
            <Select value={sortBy} onValueChange={setSortBy}>
              <SelectTrigger className="w-[160px] h-12">
                <Filter className="h-4 w-4 mr-2" />
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="popular">Most Popular</SelectItem>
                <SelectItem value="newest">Newest</SelectItem>
                <SelectItem value="rating">Highest Rated</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <Tabs value={selectedCategory} onValueChange={setSelectedCategory}>
            <TabsList className="flex-wrap h-auto gap-1 p-1">
              <TabsTrigger value="all">
                <Sparkles className="h-4 w-4 mr-1" /> All
              </TabsTrigger>
              <TabsTrigger value="featured">
                <Crown className="h-4 w-4 mr-1" /> Featured
              </TabsTrigger>
              <TabsTrigger value="ui_ux">
                <Layout className="h-4 w-4 mr-1" /> UI/UX
              </TabsTrigger>
              <TabsTrigger value="graphic">
                <FileImage className="h-4 w-4 mr-1" /> Graphics
              </TabsTrigger>
              <TabsTrigger value="logo">
                <Palette className="h-4 w-4 mr-1" /> Logos
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        {/* Results count */}
        <div role="status" aria-live="polite" className="mb-4 text-sm text-muted-foreground">
          {isLoading ? 'Loading...' : `${filteredTemplates.length} templates found`}
        </div>

        {/* Grid */}
        {isLoading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {Array.from({ length: 6 }).map((_, i) => (
              <Card key={i}>
                <CardContent className="p-0">
                  <Skeleton className="aspect-[4/3] w-full rounded-t-lg" />
                  <div className="p-4 space-y-2">
                    <Skeleton className="h-5 w-3/4" />
                    <Skeleton className="h-4 w-full" />
                    <div className="flex gap-1">
                      <Skeleton className="h-5 w-16" />
                      <Skeleton className="h-5 w-16" />
                    </div>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        ) : filteredTemplates.length === 0 ? (
          <Card>
            <CardContent className="text-center py-16">
              <Search className="h-16 w-16 text-muted-foreground mx-auto mb-4" />
              <p role="status" className="text-lg font-medium">No marketplace templates found</p>
              <p className="text-muted-foreground mt-1">Try different keywords or start with the built-in editable starter above.</p>
              <Button variant="outline" className="mt-4" onClick={() => { setSearchQuery(''); setSelectedCategory('all'); }}>
                Clear filters
              </Button>
            </CardContent>
          </Card>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {filteredTemplates.map((template, idx) => (
              <Card
                key={template.id}
                className="group overflow-hidden hover:shadow-xl transition-all duration-300 cursor-pointer border-2 hover:border-primary/30"
                onClick={() => setPreviewTemplate(template)}
              >
                <CardContent className="p-0">
                  {/* Thumbnail */}
                  <div className={`relative aspect-[4/3] bg-gradient-to-br ${gradients[idx % gradients.length]} flex items-center justify-center overflow-hidden`}>
                    {template.thumbnail ? (
                      <Image
                        src={template.thumbnail}
                        alt={template.title}
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                        loading="lazy"
                        width={320}
                        height={240}
                      />
                    ) : (
                      <div className="flex flex-col items-center gap-2 text-muted-foreground/50">
                        {getCategoryIcon(template.category?.slug)}
                        <span className="text-xs font-medium">{template.canvas_width}Ã—{template.canvas_height}</span>
                      </div>
                    )}

                    {/* Overlay actions */}
                    <div className="absolute inset-0 bg-black/0 group-hover:bg-black/30 group-focus-within:bg-black/30 transition-colors flex items-center justify-center gap-3">
                      <Button
                        size="sm"
                        className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity"
                        aria-label={`Preview ${template.title}`}
                        onClick={(e) => { e.stopPropagation(); setPreviewTemplate(template); }}
                      >
                        <Eye className="w-4 h-4 mr-1" /> Preview
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity"
                        aria-label={`Use ${template.title}`}
                        disabled={useTemplateMutation.isPending || (template.pricing_type !== 'free' && !template.is_purchased)}
                        onClick={(e) => { e.stopPropagation(); handleUseTemplate(template); }}
                      >
                        <ArrowRight className="w-4 h-4 mr-1" />
                        {template.pricing_type !== 'free' && !template.is_purchased ? 'Checkout unavailable' : 'Use'}
                      </Button>
                    </div>

                    {/* Badges */}
                    <div className="absolute top-2 left-2 flex gap-1">
                      {template.is_editors_choice && (
                        <Badge className="bg-yellow-500/90 text-white text-xs">
                          <Star className="w-3 h-3 mr-0.5 fill-current" /> Editor&apos;s Choice
                        </Badge>
                      )}
                      {template.pricing_type === 'paid' && (
                        <Badge variant="secondary" className="text-xs">
                          {template.sale_price ? (
                            <><s className="opacity-60">${template.price}</s> ${template.sale_price}</>
                          ) : (
                            `$${template.price}`
                          )}
                        </Badge>
                      )}
                      {template.pricing_type === 'free' && (
                        <Badge variant="secondary" className="text-xs bg-green-500/10 text-green-700">
                          Free
                        </Badge>
                      )}
                    </div>
                  </div>

                  {/* Info */}
                  <div className="p-4">
                    <h3 className="font-semibold text-sm truncate">{template.title}</h3>
                    <p className="text-xs text-muted-foreground mt-1 line-clamp-2">
                      {template.short_description || template.description}
                    </p>

                    {/* Tags */}
                    <div className="flex flex-wrap gap-1 mt-2">
                      {template.tags.slice(0, 3).map((tag) => (
                        <Badge key={tag} variant="outline" className="text-xs px-1.5 py-0">
                          {tag}
                        </Badge>
                      ))}
                      {template.tags.length > 3 && (
                        <span className="text-xs text-muted-foreground">+{template.tags.length - 3}</span>
                      )}
                    </div>

                    {/* Stats */}
                    <div className="flex items-center gap-3 mt-3 text-xs text-muted-foreground">
                      <span className="flex items-center gap-1">
                        <Download className="w-3 h-3" /> {formatNumber(template.downloads)}
                      </span>
                      <span className="flex items-center gap-1">
                        <Heart className="w-3 h-3" /> {formatNumber(template.favorites)}
                      </span>
                      {parseFloat(template.average_rating) > 0 && (
                        <span className="flex items-center gap-1">
                          <Star className="w-3 h-3 fill-yellow-500 text-yellow-500" />
                          {parseFloat(template.average_rating).toFixed(1)}
                        </span>
                      )}
                      <span className="ml-auto">
                        by {template.creator_name || 'Former creator'}
                      </span>
                    </div>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </main>

      {/* Preview Dialog */}
      <Dialog open={!!previewTemplate} onOpenChange={(open) => !open && setPreviewTemplate(null)}>
        {previewTemplate && (
          <DialogContent className="max-w-3xl">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                {previewTemplate.title}
                {previewTemplate.is_editors_choice && (
                  <Badge className="bg-yellow-500/90 text-white text-xs">
                    <Star className="w-3 h-3 mr-0.5 fill-current" /> Editor&apos;s Choice
                  </Badge>
                )}
              </DialogTitle>
              <DialogDescription>{previewTemplate.description}</DialogDescription>
            </DialogHeader>

            {/* Preview */}
            <div className={`aspect-video bg-gradient-to-br ${gradients[previewTemplate.id % gradients.length]} rounded-lg flex items-center justify-center overflow-hidden`}>
              {previewTemplate.thumbnail ? (
                <Image
                  src={previewTemplate.thumbnail}
                  alt={previewTemplate.title}
                  className="w-full h-full object-contain"
                  width={640}
                  height={360}
                />
              ) : (
                <div className="text-center text-muted-foreground/50">
                  {getCategoryIcon(previewTemplate.category?.slug)}
                  <p className="mt-2 text-sm">
                    {previewTemplate.canvas_width}Ã—{previewTemplate.canvas_height}px
                  </p>
                </div>
              )}
            </div>

            {/* Details */}
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div>
                <span className="text-muted-foreground">Canvas Size:</span>{' '}
                {previewTemplate.canvas_width}Ã—{previewTemplate.canvas_height}px
              </div>
              <div>
                <span className="text-muted-foreground">Category:</span>{' '}
                {previewTemplate.category?.name || 'General'}
              </div>
              <div>
                <span className="text-muted-foreground">Downloads:</span>{' '}
                {previewTemplate.downloads.toLocaleString()}
              </div>
              <div>
                <span className="text-muted-foreground">Rating:</span>{' '}
                {parseFloat(previewTemplate.average_rating).toFixed(1)} ({previewTemplate.rating_count} reviews)
              </div>
              <div className="col-span-2" aria-label="Template license">
                <span className="text-muted-foreground">License:</span>{' '}
                {previewTemplate.license_type === 'standard'
                  ? 'Legacy terms; verify rights before commercial use'
                  : `${previewTemplate.license_type} use`}
                {previewTemplate.license_type !== 'standard' && ` · Commercial use ${previewTemplate.commercial_use ? 'allowed' : 'not included'}`}
              </div>
            </div>

            <div className="flex flex-wrap gap-1">
              {previewTemplate.tags.map((tag) => (
                <Badge key={tag} variant="outline">{tag}</Badge>
              ))}
            </div>

            <DialogFooter className="gap-2">
              <Button variant="outline" onClick={() => setPreviewTemplate(null)}>
                Cancel
              </Button>
              <Button
                onClick={() => handleUseTemplate(previewTemplate)}
                disabled={useTemplateMutation.isPending || (previewTemplate.pricing_type !== 'free' && !previewTemplate.is_purchased)}
              >
                {useTemplateMutation.isPending ? (
                  <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Creating...</>
                ) : (
                  <><ArrowRight className="w-4 h-4 mr-2" />
                    {previewTemplate.pricing_type !== 'free' && !previewTemplate.is_purchased ? 'Checkout unavailable' : 'Use This Template'}</>
                )}
              </Button>
            </DialogFooter>
            {previewTemplate.pricing_type !== 'free' && !previewTemplate.is_purchased && (
              <p role="status" className="text-sm text-muted-foreground">Paid checkout is not configured yet. This template cannot be purchased or copied.</p>
            )}
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
