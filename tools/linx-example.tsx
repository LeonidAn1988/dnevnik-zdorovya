import { createRoot } from 'react-dom/client'
import { CgmDemoExample } from '../src/ui/CgmDemo'

// Standalone preview. No diary bootstrap, storage, platform or service worker.
createRoot(document.getElementById('example')!).render(<CgmDemoExample />)
