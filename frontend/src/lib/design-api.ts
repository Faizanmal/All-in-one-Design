/**
 * API Client for AI-Powered Design Tool
 */
import axios, { AxiosInstance, AxiosError } from 'axios';
import { clearAuthTokens, getAccessToken } from '@/lib/auth-token';
import { refreshAccessToken } from '@/lib/auth-refresh';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000/api';

// Create axios instance
const apiClient: AxiosInstance = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
  timeout: 120000, // 120s — multi-provider failover can take longer
  withCredentials: true, // Allow CORS with credentials
});

// Request interceptor to add auth token
apiClient.interceptors.request.use(
  (config) => {
    const token = getAccessToken();
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

// Response interceptor for error handling
apiClient.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const originalRequest = error.config as
      | (import('axios').InternalAxiosRequestConfig & { _retry?: boolean })
      | undefined;

    if (error.response?.status === 401 && originalRequest && !originalRequest._retry) {
      originalRequest._retry = true;
      const access = await refreshAccessToken(API_BASE_URL);
      if (access) {
        originalRequest.headers.Authorization = `Bearer ${access}`;
        return apiClient(originalRequest);
      }
      if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
        window.location.assign('/login');
      }
    }
    return Promise.reject(error);
  }
);

// ============= Types =============

export interface Project {
  id: number;
  name: string;
  description: string;
  project_type: 'graphic' | 'ui_ux' | 'logo';
  canvas_width: number;
  canvas_height: number;
  canvas_background: string;
  design_data: Record<string, unknown> | null;
  design_compat?: {
    editable: boolean;
    message?: string;
    warnings?: string[];
    trace_id?: string;
  };
  content_revision?: number;
  deleted_at?: string | null;
  ai_prompt: string;
  color_palette: string[];
  suggested_fonts: string[];
  created_at: string;
  updated_at: string;
  is_public: boolean;
  user_name: string;
  collaborator_names: string[];
  components: DesignComponent[];
}

/** 409 save_conflict payload from save_design */
export interface SaveConflictError {
  code: 'save_conflict';
  error: string;
  message: string;
  retryable: boolean;
  resolution: {
    action: string;
    options: string[];
    hint: string;
  };
  server: {
    content_revision: number;
    updated_at: string | null;
    etag: string;
  };
  trace_id: string;
}

export interface DesignComponent {
  id: number;
  project: number;
  component_type: 'text' | 'image' | 'shape' | 'button' | 'icon' | 'group' | 'frame' | 'map' | 'chart';
  properties: Record<string, unknown>;
  z_index: number;
  ai_generated: boolean;
  ai_prompt: string;
  created_at: string;
  updated_at: string;
}

export interface AIGenerationRequest {
  id: number;
  request_type: 'layout' | 'logo' | 'color_palette' | 'text_content' | 'image' | 'refinement';
  status: 'pending' | 'processing' | 'completed' | 'failed';
  prompt: string;
  parameters: Record<string, unknown>;
  result: Record<string, unknown> | null;
  error_message: string;
  trace_id?: string;
  model_used: string;
  tokens_used: number | null;
  created_at: string;
  completed_at: string | null;
}

export interface Template {
  id: number;
  name: string;
  description: string;
  category: string;
  design_data: Record<string, unknown>;
  thumbnail_url: string;
  width: number;
  height: number;
  tags: string[];
  color_palette: string[];
  is_premium: boolean;
  is_public: boolean;
  use_count: number;
  ai_generated: boolean;
}

// ============= Auth API =============

export const authAPI = {
  login: async (username: string, password: string) => {
    const response = await apiClient.post('/auth/login/', { username, password });
    return response.data;
  },
  
  register: async (username: string, email: string, password: string) => {
    const response = await apiClient.post('/auth/register/', { username, email, password });
    return response.data;
  },
  
  logout: () => {
    clearAuthTokens();
  },
};

// ============= Projects API =============

export const projectsAPI = {
  list: async () => {
    const response = await apiClient.get<Project[]>('/v1/projects/');
    return response.data;
  },
  
  myProjects: async (signal?: AbortSignal) => {
    const response = await apiClient.get<Project[]>('/v1/projects/my_projects/', { signal });
    return response.data;
  },
  
  get: async (id: number, signal?: AbortSignal) => {
    const response = await apiClient.get<Project>(`/v1/projects/${id}/`, { signal });
    return response.data;
  },
  
  create: async (data: Partial<Project>) => {
    const response = await apiClient.post<Project>('/v1/projects/', data);
    return response.data;
  },
  
  update: async (id: number, data: Partial<Project>) => {
    const response = await apiClient.patch<Project>(`/v1/projects/${id}/`, data);
    return response.data;
  },
  
  delete: async (id: number) => {
    await apiClient.delete(`/v1/projects/${id}/`);
  },
  
  saveDesign: async (
    id: number,
    design_data: Record<string, unknown>,
    options?: {
      base_revision?: number;
      force?: boolean;
      create_version?: boolean;
      signal?: AbortSignal;
    }
  ) => {
    const body: Record<string, unknown> = { design_data };
    if (options?.base_revision !== undefined) {
      body.base_revision = options.base_revision;
    }
    if (options?.force) {
      body.force = true;
    }
    if (options?.create_version !== undefined) {
      body.create_version = options.create_version;
    }
    const headers: Record<string, string> = {};
    if (options?.base_revision !== undefined) {
      headers['If-Match'] = `rev-${options.base_revision}`;
    }
    const response = await apiClient.post<Project>(
      `/v1/projects/${id}/save_design/`,
      body,
      { headers, signal: options?.signal }
    );
    return response.data;
  },

  createBackup: async (id: number) => {
    const response = await apiClient.post(`/v1/projects/${id}/create_backup/`);
    return response.data;
  },

  restoreBackup: async (filename: string) => {
    const response = await apiClient.post(`/v1/projects/restore_backup/`, { filename });
    return response.data;
  },

  recoverProject: async (id: number) => {
    const response = await apiClient.post(`/v1/projects/${id}/recover/`);
    return response.data;
  },
  
  createVersion: async (id: number) => {
    const response = await apiClient.post(`/v1/projects/${id}/create_version/`);
    return response.data;
  },
  
  getVersions: async (id: number) => {
    const response = await apiClient.get(`/v1/projects/${id}/versions/`);
    return response.data;
  },
  
  restoreVersion: async (id: number, version_number: number) => {
    const response = await apiClient.post(
      `/v1/projects/${id}/restore_version/`,
      { version_number }
    );
    return response.data;
  },
  
  addCollaborator: async (id: number, username: string) => {
    const response = await apiClient.post(
      `/v1/projects/${id}/add_collaborator/`,
      { username }
    );
    return response.data;
  },

  duplicate: async (id: number) => {
    const response = await apiClient.post(`/v1/projects/${id}/duplicate/`);
    return response.data;
  },

  exportDesign: async (id: number, format: string) => {
    // generic export helper - uses same endpoints as export-api
    const supported = ['png', 'jpg', 'svg', 'pdf', 'webp'];
    const fmt = supported.includes(format) ? format : 'png';
    const response = await apiClient.post(
      `/v1/projects/${id}/export_${fmt}/`,
      {},
      { responseType: 'blob' as const }
    );
    return response.data;
  },
};

// ============= AI Services API =============

export const aiAPI = {
  generateLayout: async (
    prompt: string, 
    design_type: 'graphic' | 'ui_ux' | 'logo' = 'ui_ux',
    additionalParams?: Record<string, unknown>
  ) => {
    const response = await apiClient.post('/ai/generate-layout/', {
      prompt,
      design_type,
      ...additionalParams,
    });
    return response.data;
  },
  
  generateLogo: async (params: {
    company_name: string;
    industry?: string;
    style?: string;
    vision?: string;
    colors?: string[];
    canvas_width?: number;
    canvas_height?: number;
  }, signal?: AbortSignal) => {
    const response = await apiClient.post('/ai/generate-logo/', params, { signal });
    return response.data;
  },
  
  generateColorPalette: async (theme: string) => {
    const response = await apiClient.post('/ai/generate-color-palette/', { theme });
    return response.data;
  },
  
  suggestFonts: async (design_style: string, purpose: string = 'general') => {
    const response = await apiClient.post('/ai/suggest-fonts/', {
      design_style,
      purpose,
    });
    return response.data;
  },
  
  refineDesign: async (
    current_design: Record<string, unknown>,
    refinement_instruction: string,
    target_ids?: string[],
  ) => {
    const response = await apiClient.post('/ai/refine-design/', {
      current_design,
      refinement_instruction,
      ...(target_ids ? { target_ids } : {}),
    });
    return response.data;
  },
  
  generateImage: async (prompt: string, size: string = '1024x1024', style: string = 'vivid') => {
    const response = await apiClient.post('/ai/generate-image/', {
      prompt,
      size,
      style,
    });
    return response.data;
  },
  
  getRequests: async () => {
    const response = await apiClient.get<AIGenerationRequest[]>('/ai/requests/');
    return response.data;
  },
};

// ============= Components API =============

export const componentsAPI = {
  list: async (project_id: number) => {
    const response = await apiClient.get<DesignComponent[]>('/v1/projects/components/', {
      params: { project_id },
    });
    return response.data;
  },
  
  create: async (data: Partial<DesignComponent>) => {
    const response = await apiClient.post<DesignComponent>('/v1/projects/components/', data);
    return response.data;
  },
  
  update: async (id: number, data: Partial<DesignComponent>) => {
    const response = await apiClient.patch<DesignComponent>(`/v1/projects/components/${id}/`, data);
    return response.data;
  },
  
  delete: async (id: number) => {
    await apiClient.delete(`/v1/projects/components/${id}/`);
  },
};


// re-export additional api objects
export { teamsAPI } from './teams-api';

export default apiClient;
