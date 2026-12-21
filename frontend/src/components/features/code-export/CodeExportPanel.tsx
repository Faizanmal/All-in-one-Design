"use client";

import React, { useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Download, Code2, FileCode, Layers, Ruler, Palette } from 'lucide-react';
import { CodeExport } from '@/components/developer/CodeExport';

interface CodeExportPanelProps {
  projectId?: string;
  selectedElements?: unknown[];
}

export const CodeExportPanel: React.FC<CodeExportPanelProps> = ({ projectId }) => (
  <Card className="w-full">
    <CardHeader>
      <CardTitle className="flex items-center gap-2"><Code2 className="h-5 w-5" />Code Export</CardTitle>
      <CardDescription>Generate a constrained, editable handoff from a saved project.</CardDescription>
    </CardHeader>
    <CardContent>
      {projectId ? <CodeExport projectId={projectId} /> : <p role="status">Open a saved project in the editor and choose Code to generate a real export. Demo placeholder code is disabled.</p>}
    </CardContent>
  </Card>
);
export const DesignSpecPanel: React.FC = () => {
  const specs = [
    { label: 'Width', value: '1920px', icon: Ruler },
    { label: 'Height', value: '1080px', icon: Ruler },
    { label: 'Layers', value: '24', icon: Layers },
    { label: 'Colors', value: '12', icon: Palette },
  ];

  return (
    <Card>
      <CardHeader>
        <CardTitle>Design Specifications</CardTitle>
        <CardDescription>Technical details and measurements</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-2 gap-4">
          {specs.map((spec) => (
            <div key={spec.label} className="flex items-center gap-3 p-4 border rounded-lg">
              <spec.icon className="h-5 w-5 text-muted-foreground" />
              <div>
                <p className="text-sm text-muted-foreground">{spec.label}</p>
                <p className="text-lg font-semibold">{spec.value}</p>
              </div>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
};

export const DeveloperHandoff: React.FC = () => {
  const [activeTab, setActiveTab] = useState('assets');

  return (
    <Card>
      <CardHeader>
        <CardTitle>Developer Handoff</CardTitle>
        <CardDescription>Complete package for development team</CardDescription>
      </CardHeader>
      <CardContent>
        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList className="grid w-full grid-cols-3">
            <TabsTrigger value="assets">Assets</TabsTrigger>
            <TabsTrigger value="tokens">Tokens</TabsTrigger>
            <TabsTrigger value="docs">Documentation</TabsTrigger>
          </TabsList>
          <TabsContent value="assets" className="space-y-4">
            <div className="grid gap-2">
              <Button variant="outline" className="justify-start">
                <Download className="h-4 w-4 mr-2" />
                Download All Assets (.zip)
              </Button>
              <Button variant="outline" className="justify-start">
                <FileCode className="h-4 w-4 mr-2" />
                Export SVG Sprites
              </Button>
              <Button variant="outline" className="justify-start">
                <Palette className="h-4 w-4 mr-2" />
                Export Icon Set
              </Button>
            </div>
          </TabsContent>
          <TabsContent value="tokens" className="space-y-4">
            <div className="space-y-2">
              <p className="text-sm text-muted-foreground">Design tokens for consistent styling</p>
              <Button className="w-full">Generate Design Tokens</Button>
            </div>
          </TabsContent>
          <TabsContent value="docs" className="space-y-4">
            <div className="space-y-2">
              <p className="text-sm text-muted-foreground">Automated documentation for developers</p>
              <Button className="w-full">Generate Documentation</Button>
            </div>
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
};
