'use client';

import React, { useState, useEffect, useCallback } from 'react';
import apiClient from '@/lib/api';

interface DesignInsight {
  id: string;
  type: 'performance' | 'suggestion' | 'trend' | 'alert';
  severity: 'info' | 'warning' | 'success' | 'critical';
  title: string;
  description: string;
  metric?: string;
  value?: number;
  change?: number;
  action?: {
    label: string;
    url: string;
  };
  created_at: string;
}

export function InsightsPanel() {
  const [insights, setInsights] = useState<DesignInsight[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeFilter, setActiveFilter] = useState<'all' | DesignInsight['type']>('all');

  const fetchInsights = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const response = await apiClient.get<{ results?: DesignInsight[] } | DesignInsight[]>('/v1/analytics/insights/');
      const payload = response.data;
      const results = Array.isArray(payload) ? payload : payload?.results;
      if (!Array.isArray(results)) throw new Error('invalid_insights_payload');
      setInsights(results);
    } catch (error) {
      const responseError = error as { response?: { status?: number; headers?: Record<string, string> } };
      const traceId = responseError.response?.headers?.['x-request-id'] || responseError.response?.headers?.['X-Request-ID'];
      setLoadError(`${responseError.response?.status === 403 || responseError.response?.status === 404 ? 'Insights are unavailable for this account.' : 'Insights could not be loaded. Retry the request.'}${traceId ? ` Reference ID: ${traceId}` : ''}`);
      setInsights([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchInsights();
  }, [fetchInsights]);

  const getSeverityStyles = (severity: DesignInsight['severity']) => {
    switch (severity) {
      case 'success':
        return { bg: 'bg-green-50', border: 'border-green-200', icon: '✓', iconBg: 'bg-green-100', iconColor: 'text-green-600' };
      case 'warning':
        return { bg: 'bg-yellow-50', border: 'border-yellow-200', icon: '⚠', iconBg: 'bg-yellow-100', iconColor: 'text-yellow-600' };
      case 'critical':
        return { bg: 'bg-red-50', border: 'border-red-200', icon: '!', iconBg: 'bg-red-100', iconColor: 'text-red-600' };
      default:
        return { bg: 'bg-blue-50', border: 'border-blue-200', icon: 'i', iconBg: 'bg-blue-100', iconColor: 'text-blue-600' };
    }
  };

  const getTypeIcon = (type: DesignInsight['type']) => {
    switch (type) {
      case 'performance':
        return '📊';
      case 'suggestion':
        return '💡';
      case 'trend':
        return '📈';
      case 'alert':
        return '🔔';
      default:
        return '📌';
    }
  };

  const filteredInsights = activeFilter === 'all' 
    ? insights 
    : insights.filter((i) => i.type === activeFilter);

  const INSIGHT_FILTERS = [
    { value: 'all', label: 'All', icon: '📋' },
    { value: 'performance', label: 'Performance', icon: '📊' },
    { value: 'suggestion', label: 'Suggestions', icon: '💡' },
    { value: 'trend', label: 'Trends', icon: '📈' },
    { value: 'alert', label: 'Alerts', icon: '🔔' },
  ];

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div role="status" aria-live="polite" aria-label="Loading insights" className="animate-spin rounded-full h-12 w-12 border-b-2 border-purple-600" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 p-6">
      <div className="max-w-7xl mx-auto">
        <div className="flex items-center justify-between mb-8">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Project Insights</h1>
            <p className="text-gray-500">Project findings saved for your account</p>
          </div>
          <button
            onClick={fetchInsights}
            disabled={loading}
            aria-busy={loading}
            className="px-4 py-2 bg-purple-600 text-white rounded-lg font-medium hover:bg-purple-700"
          >
            {loading ? 'Loading insights…' : 'Refresh Insights'}
          </button>
        </div>

        {loadError && (
          <div role="alert" className="mb-6 rounded-lg border border-red-300 bg-red-50 p-4 text-red-800">
            <p>{loadError}</p>
            <button onClick={() => void fetchInsights()} className="mt-2 font-medium underline" disabled={loading}>
              Retry loading insights
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Main Insights */}
          <div className="lg:col-span-2 space-y-6">
            {/* Filter Tabs */}
            <div className="bg-white rounded-lg shadow-sm p-2 flex gap-1">
              {INSIGHT_FILTERS.map((filter) => (
                <button
                  key={filter.value}
                  onClick={() => setActiveFilter(filter.value as typeof activeFilter)}
                  className={`flex-1 flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                    activeFilter === filter.value
                      ? 'bg-purple-100 text-purple-700'
                      : 'text-gray-600 hover:bg-gray-100'
                  }`}
                >
                  <span>{filter.icon}</span>
                  <span className="hidden md:inline">{filter.label}</span>
                </button>
              ))}
            </div>

            {/* Insights List */}
            <div className="space-y-4">
              {filteredInsights.map((insight) => {
                const styles = getSeverityStyles(insight.severity);
                return (
                  <div
                    key={insight.id}
                    className={`${styles.bg} border ${styles.border} rounded-lg p-4`}
                  >
                    <div className="flex items-start gap-4">
                      <div className={`${styles.iconBg} w-10 h-10 rounded-lg flex items-center justify-center text-lg`}>
                        {getTypeIcon(insight.type)}
                      </div>
                      <div className="flex-1">
                        <div className="flex items-center gap-2 mb-1">
                          <h3 className="font-semibold text-gray-900">{insight.title}</h3>
                          {insight.change !== undefined && (
                            <span
                              className={`text-sm font-medium ${
                                insight.change > 0 ? 'text-green-600' : 'text-red-600'
                              }`}
                            >
                              {insight.change > 0 ? '↑' : '↓'} {Math.abs(insight.change)}%
                            </span>
                          )}
                        </div>
                        <p className="text-gray-600 text-sm mb-2">{insight.description}</p>
                        <div className="flex items-center justify-between">
                          <span className="text-xs text-gray-400">
                            {new Date(insight.created_at).toLocaleDateString('en-US', {
                              month: 'short',
                              day: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                          {insight.action && (
                            <a
                              href={insight.action.url}
                              className="text-sm text-purple-600 font-medium hover:underline"
                            >
                              {insight.action.label} →
                            </a>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}

              {filteredInsights.length === 0 && (
                <div className="bg-white rounded-lg shadow-sm p-8 text-center">
                  <p className="text-gray-500">{insights.length === 0 ? 'No saved insights yet. Analyze a project to see findings here.' : 'No insights found for this filter.'}</p>
                </div>
              )}
            </div>
          </div>

        </div>
      </div>
    </div>
  );
}
