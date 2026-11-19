'use client';
import { AssetManager } from '@/components/asset-management/AssetManager';
import { MainHeader } from '@/components/layout/MainHeader';
export default function Page() { return <div className='min-h-screen'><MainHeader /><main className='p-6'><AssetManager /></main></div>; }
