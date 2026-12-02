import type { ProjectChoice } from './Onboarding.js'

interface DesktopBridge {
  integratedTitleBar: boolean
  openAppMenu(x: number, y: number): Promise<void>
  setCaptionInk(color: string): void
  chooseFolder(): Promise<string | undefined>
  onOpenProject(listener: (choice: ProjectChoice) => void): () => void
  onConnectAgent(listener: () => void): () => void
}

/** Present only inside the desktop app, see desktop/preload.cjs. */
export const desktop = (globalThis as { pabaluDesktop?: DesktopBridge }).pabaluDesktop
