'use client';
import { FeatureWorkspace } from '@/components/workspace/FeatureWorkspace';
import { featureWorkspaces } from '@/lib/feature-workspaces';
export default function Page() { return <FeatureWorkspace config={featureWorkspaces['interactive-components']} />; }
