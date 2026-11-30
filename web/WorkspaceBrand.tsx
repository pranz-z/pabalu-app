import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { desktop } from './desktop.js'

export function WorkspaceBrand() {
  const [open, setOpen] = useState(false)
  const brand = <><svg viewBox="0 0 24 26" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
    <path d="M5 4v16h8M5 9h12V4" /><rect x="14" y="1" width="6" height="6" rx="1" /><rect x="11" y="17" width="6" height="6" rx="1" />
  </svg>Pabalu</>
  if (!desktop?.integratedTitleBar) return <strong className="workspace-brand">{brand}</strong>
  const { openAppMenu } = desktop
  return <button type="button" className="workspace-brand app-menu" aria-label="Pabalu menu" title="Pabalu menu" aria-haspopup="menu" aria-expanded={open}
    onClick={event => {
      if (open) return
      const { left, bottom } = event.currentTarget.getBoundingClientRect()
      setOpen(true)
      const closed = () => setOpen(false)
      void openAppMenu(left, bottom).then(closed, closed)
    }}>{brand}<ChevronDown className="menu-chevron" aria-hidden /></button>
}
