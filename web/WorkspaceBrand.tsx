import { brandIcon } from '../src/shared/brand.js'
import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { desktop } from './desktop.js'

export function WorkspaceBrand() {
  const [open, setOpen] = useState(false)
  const brand = <><img src={brandIcon} width="26" height="26" alt="" />Pabalu</>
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
