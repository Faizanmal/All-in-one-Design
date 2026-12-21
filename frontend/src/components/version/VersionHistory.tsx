'use client';

import React, { useState } from 'react';
import Image from 'next/image';
import { 
  useProjectVersions, 
  useCreateSnapshot, 
  useRestoreVersion, 
  useVersionDiff,
  useProjectBranches,
  useCreateBranch,
  ProjectSnapshot,
  Branch 
} from '@/hooks/use-new-features';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { 
  History, 
  GitBranch, 
  RotateCcw, 
  Save,
  User,
  Clock,
  Layers,
  ChevronRight,
  Diff
} from 'lucide-react';

interface VersionHistoryProps {
  projectId: string;
}

// Temporary Diff component until proper import is available
const DiffIcon = Diff || (() => <div className="w-4 h-4 border rounded" />);

interface VersionsResponse {
  versions: ProjectSnapshot[];
  // Add other fields if needed
}

export function VersionHistory({ projectId, onRestored, beforeRestore }: VersionHistoryProps & {
  onRestored?: () => Promise<void> | void;
  beforeRestore?: () => Promise<void> | void;
}) {
  const [selectedBranch, setSelectedBranch] = useState<string>('main');
  const [compareFrom, setCompareFrom] = useState<number | null>(null);
  const [compareTo, setCompareTo] = useState<number | null>(null);
  const [showSaveDialog, setShowSaveDialog] = useState(false);
  const [showBranchDialog, setShowBranchDialog] = useState(false);
  const [snapshotLabel, setSnapshotLabel] = useState('');
  const [changeSummary, setChangeSummary] = useState('');
  const [newBranchName, setNewBranchName] = useState('');
  const [branchFromVersion, setBranchFromVersion] = useState('');
  const [operationMessage, setOperationMessage] = useState('');
  const [operationError, setOperationError] = useState('');

  const { data: versionsData, isLoading, isError: versionsFailed, refetch: retryVersions } = useProjectVersions(projectId, {
    branch: selectedBranch,
    limit: 50 
  }) as { data: VersionsResponse | undefined; isLoading: boolean; isError: boolean; refetch: () => unknown };
  const { data: branches, isError: branchesFailed, refetch: retryBranches } = useProjectBranches(projectId);
  const createSnapshot = useCreateSnapshot();
  const restoreVersion = useRestoreVersion();
  const versionDiff = useVersionDiff();
  const createBranch = useCreateBranch();

  const versions: ProjectSnapshot[] = versionsData?.versions || [];

  const handleSaveSnapshot = async () => {
    setOperationError('');
    setOperationMessage('');
    try {
      await createSnapshot.mutateAsync({
        projectId,
        label: snapshotLabel,
        changeSummary,
        branchName: selectedBranch,
      });
      setShowSaveDialog(false);
      setSnapshotLabel('');
      setChangeSummary('');
      setOperationMessage('Version saved.');
    } catch (error) {
      setOperationError(error instanceof Error ? error.message : 'Could not save this version. Retry.');
    }
  };

  const handleRestore = async (versionNumber: number) => {
    if (!window.confirm(`Restore to version ${versionNumber}? Your current version will remain available for redo.`)) return;
    setOperationError('');
    setOperationMessage('');
    try {
      await beforeRestore?.();
      await restoreVersion.mutateAsync({
        projectId,
        versionNumber,
        createBackup: true,
      });
      await onRestored?.();
      setOperationMessage(`Restored version ${versionNumber}. The previous design is saved in history.`);
    } catch (error) {
      setOperationError(error instanceof Error ? error.message : 'Restore failed. Your current design was preserved. Retry.');
    }
  };

  const handleCompare = async () => {
    if (compareFrom && compareTo) {
      setOperationError('');
      try {
        await versionDiff.mutateAsync({ projectId, fromVersion: compareFrom, toVersion: compareTo });
      } catch (error) {
        setOperationError(error instanceof Error ? error.message : 'Could not compare versions. Retry.');
      }
    }
  };

  const handleCreateBranch = async () => {
    setOperationError('');
    try {
      await createBranch.mutateAsync({ projectId, branchName: newBranchName.trim(), fromVersion: branchFromVersion ? Number(branchFromVersion) : undefined });
      setShowBranchDialog(false);
      setNewBranchName('');
      setSelectedBranch(newBranchName.trim());
      setOperationMessage(`Branch ${newBranchName.trim()} created from ${branchFromVersion ? `version ${branchFromVersion}` : 'the latest saved version'}. The main design was not changed.`);
    } catch (error) {
      setOperationError(error instanceof Error ? error.message : 'Could not create branch. Check the name and retry.');
    }
  };

  const getChangeTypeBadge = (type: string) => {
    const variants: Record<string, { label: string; variant: 'default' | 'secondary' | 'outline' }> = {
      manual: { label: 'Manual', variant: 'default' },
      auto: { label: 'Auto', variant: 'secondary' },
      restore: { label: 'Restored', variant: 'outline' },
      branch: { label: 'Branch', variant: 'outline' },
      ai_generated: { label: 'AI', variant: 'secondary' },
    };
    const config = variants[type] || { label: type, variant: 'outline' };
    return <Badge variant={config.variant}>{config.label}</Badge>;
  };

  if (isLoading) {
    return (
      <div role="status" aria-live="polite" className="animate-pulse space-y-4">
        <span className="sr-only">Loading version history</span>
        <div className="h-10 bg-gray-200 rounded w-1/3"></div>
        <div className="h-64 bg-gray-200 rounded"></div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {(versionsFailed || branchesFailed) && (
        <div role="alert" className="rounded-md border border-destructive p-3 text-sm">
          Could not load all version history. Your design is unchanged.
          <Button variant="outline" size="sm" className="ml-3" onClick={() => { void retryVersions(); void retryBranches(); }}>
            Retry loading
          </Button>
        </div>
      )}
      {operationError && <div role="alert" className="rounded-md border border-destructive p-3 text-sm">{operationError}</div>}
      {operationMessage && <p role="status" aria-live="polite" className="text-sm text-muted-foreground">{operationMessage}</p>}
      {/* Header Actions */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <History className="h-5 w-5" />
          <h2 className="text-lg font-semibold">Version History</h2>
        </div>
        <div className="flex items-center gap-2">
          {/* Branch Selector */}
          <Select value={selectedBranch} onValueChange={setSelectedBranch}>
            <SelectTrigger className="w-40">
              <GitBranch className="h-4 w-4 mr-2" />
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {branches?.map((branch: Branch) => (
                <SelectItem key={branch.name} value={branch.name}>
                  {branch.name} ({branch.snapshot_count})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {/* New Branch Button */}
          <Dialog open={showBranchDialog} onOpenChange={setShowBranchDialog}>
            <DialogTrigger asChild>
              <Button variant="outline" size="sm">
                <GitBranch className="h-4 w-4 mr-2" />
                New Branch
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Create New Branch</DialogTitle>
                <DialogDescription>
                  Start an independent branch from a saved editable revision. The main design remains unchanged.
                </DialogDescription>
              </DialogHeader>
              <Input
                placeholder="Branch name"
                aria-label="New branch name"
                value={newBranchName}
                onChange={(e) => setNewBranchName(e.target.value)}
              />
              <label className="grid gap-2 text-sm">
                Start from version
                <Select value={branchFromVersion} onValueChange={setBranchFromVersion}>
                  <SelectTrigger aria-label="Branch starting version"><SelectValue placeholder="Latest saved version" /></SelectTrigger>
                  <SelectContent>
                    {versions.map((version) => <SelectItem key={version.version_number} value={String(version.version_number)}>v{version.version_number}{version.version_label ? ` · ${version.version_label}` : ''}</SelectItem>)}
                  </SelectContent>
                </Select>
              </label>
              <DialogFooter>
                <Button onClick={handleCreateBranch} disabled={!newBranchName.trim() || createBranch.isPending || versions.length === 0}>
                  {createBranch.isPending ? 'Creating…' : 'Create Branch'}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>

          {/* Save Version Button */}
          <Dialog open={showSaveDialog} onOpenChange={setShowSaveDialog}>
            <DialogTrigger asChild>
              <Button size="sm">
                <Save className="h-4 w-4 mr-2" />
                Save Version
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Save Version</DialogTitle>
                <DialogDescription>
                  Create a snapshot of the current design state.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4">
                <Input
                  placeholder="Version label (optional)"
                  aria-label="Version label (optional)"
                  value={snapshotLabel}
                  onChange={(e) => setSnapshotLabel(e.target.value)}
                />
                <Textarea
                  placeholder="What changed? (optional)"
                  aria-label="Change summary (optional)"
                  value={changeSummary}
                  onChange={(e) => setChangeSummary(e.target.value)}
                  rows={3}
                />
              </div>
              <DialogFooter>
                <Button onClick={handleSaveSnapshot} disabled={createSnapshot.isPending}>
                  {createSnapshot.isPending ? 'Saving...' : 'Save'}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      {/* Compare Versions */}
      <Card>
        <CardHeader className="py-3">
          <CardTitle className="text-sm font-medium flex items-center gap-2">
            <DiffIcon className="h-4 w-4" />
            Compare Versions
          </CardTitle>
        </CardHeader>
        <CardContent className="py-3">
          <div className="flex items-center gap-2">
            <Select 
              value={compareFrom?.toString() || ''} 
              onValueChange={(v) => setCompareFrom(parseInt(v))}
            >
              <SelectTrigger className="w-32">
                <span className="sr-only">Compare from version</span>
                <SelectValue placeholder="From v..." />
              </SelectTrigger>
              <SelectContent>
                {versions.map((v) => (
                  <SelectItem key={v.version_number} value={v.version_number.toString()}>
                    v{v.version_number}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <ChevronRight className="h-4 w-4" />
            <Select 
              value={compareTo?.toString() || ''} 
              onValueChange={(v) => setCompareTo(parseInt(v))}
            >
              <SelectTrigger className="w-32">
                <span className="sr-only">Compare to version</span>
                <SelectValue placeholder="To v..." />
              </SelectTrigger>
              <SelectContent>
                {versions.map((v) => (
                  <SelectItem key={v.version_number} value={v.version_number.toString()}>
                    v{v.version_number}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button 
              size="sm" 
              onClick={handleCompare}
              disabled={!compareFrom || !compareTo || versionDiff.isPending}
            >
              Compare
            </Button>
          </div>

          {/* Diff Results */}
          {versionDiff.data && (
            <div className="mt-4 p-3 bg-gray-50 rounded-lg">
              <h4 className="font-medium mb-2">
                Changes: v{versionDiff.data.from_version} → v{versionDiff.data.to_version}
              </h4>
              <div className="flex gap-4 text-sm">
                <span className="text-green-600">
                  +{versionDiff.data.diff.summary.added_count} added
                </span>
                <span className="text-red-600">
                  -{versionDiff.data.diff.summary.removed_count} removed
                </span>
                <span className="text-yellow-600">
                  ~{versionDiff.data.diff.summary.modified_count} modified
                </span>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Version List */}
      <Card>
        <CardContent className="py-4">
          {versions.length === 0 ? (
            <p className="text-center text-muted-foreground py-8">
              No versions saved yet. Click &quot;Save Version&quot; to create one.
            </p>
          ) : (
            <div className="space-y-4">
              {versions.map((version) => (
                <div 
                  key={version.id}
                  className="flex items-start gap-4 p-3 border rounded-lg hover:bg-gray-50"
                >
                  {/* Thumbnail */}
                  <div className="w-16 h-12 bg-gray-100 rounded flex items-center justify-center flex-shrink-0">
                    {version.thumbnail_url ? (
                      <Image 
                        src={version.thumbnail_url} 
                        alt={`Version ${version.version_number}`}
                        fill
                        className="object-cover rounded"
                      />
                    ) : (
                      <Layers className="h-6 w-6 text-gray-400" />
                    )}
                  </div>

                  {/* Version Info */}
                  <div className="flex-grow min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold">v{version.version_number}</span>
                      {version.version_label && (
                        <Badge variant="outline">{version.version_label}</Badge>
                      )}
                      {version.is_branch_head && (
                        <Badge variant="secondary">HEAD</Badge>
                      )}
                      {getChangeTypeBadge(version.change_type)}
                    </div>
                    <p className="text-sm text-muted-foreground truncate">
                      {version.change_summary || 'No description'}
                    </p>
                    <div className="flex items-center gap-4 mt-1 text-xs text-muted-foreground">
                      <span className="flex items-center gap-1">
                        <User className="h-3 w-3" />
                        {version.created_by_username}
                      </span>
                      <span className="flex items-center gap-1">
                        <Clock className="h-3 w-3" />
                        {new Date(version.created_at).toLocaleString()}
                      </span>
                      <span className="flex items-center gap-1">
                        <Layers className="h-3 w-3" />
                        {version.components_count} components
                      </span>
                    </div>
                  </div>

                  {/* Actions */}
                  <div className="flex items-center gap-2 flex-shrink-0">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleRestore(version.version_number)}
                      disabled={restoreVersion.isPending}
                    >
                      <RotateCcw className="h-4 w-4 mr-1" />
                      Restore
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export default VersionHistory;
