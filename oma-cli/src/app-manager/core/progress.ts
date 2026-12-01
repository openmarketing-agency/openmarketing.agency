// Public progress contains fixed stage codes and catalog IDs, never journal or command output.
export type AppStage =
  | { stage: 'checking_host' | 'preparing_runtime' | 'creating_network' | 'loading_catalog' | 'checking_ingress' | 'checking_capacity'
      | 'pausing_agents' | 'syncing_agent_profiles' | 'resuming_agents' }
  | { stage: 'configuring_app' | 'pulling_images' | 'starting_app' | 'setting_up_app' | 'verifying_app' | 'stopping_app' | 'restarting_app'; app_id: string };
export type AppProgress = AppStage & { status: 'running' | 'succeeded' | 'failed' };
export type ReportAppProgress = (progress: AppProgress) => void;
