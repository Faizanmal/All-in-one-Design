'use client';
import { GeneralAnalyticsDashboard } from '@/components/features/general-analytics/GeneralAnalyticsDashboard';
import { MainHeader } from '@/components/layout/MainHeader';
export default function Page() { return <div className='min-h-screen'><MainHeader /><main className='p-6'><GeneralAnalyticsDashboard /></main></div>; }
