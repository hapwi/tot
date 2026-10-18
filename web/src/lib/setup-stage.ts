import { isConnected, type TotState } from '@/lib/api'

export type SetupStage = 'connect' | 'discover' | 'model' | 'ready'

export function setupStage(state: TotState): SetupStage {
  if (!isConnected(state)) return 'connect'
  if (!state.discovery) return 'discover'
  if (!state.selection) return 'model'
  return 'ready'
}
