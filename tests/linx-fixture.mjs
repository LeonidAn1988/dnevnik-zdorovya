import { build } from 'esbuild'

// Only installed in disposable test profiles. Use the actual UI, account
// storage and recipient. Never export the account key or the raw bearer.
export async function makeLinxFixture() {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
      import {createRoot} from 'react-dom/client'
      import {useLinxLive} from './src/account/useLinxLive'
      import {LinxBanner,LinxSettings} from './src/ui/LinxLive'
      import {storedAccount} from './src/platform/web/account'
      import {testDelivery} from './src/account/linxCheck'
      import {activePair} from './src/account/transport'
      import {webStorage as db} from './src/platform/web/storage'
      const person='mock-person'
      let root
      function Demo({device,person}){
        const live=useLinxLive({connected:true,peer:true,backgroundDevice:device},true,person,'Тестовый профиль')
        return <><LinxBanner live={live}/><LinxSettings live={live}/></>
      }
      window.linxFixture={
        async view(id=person){
          const {link}=await storedAccount()
          if(!root)root=createRoot(document.body.appendChild(document.createElement('main')))
          root.render(<Demo device={link.device} person={id}/>)
        },
        async probe(timeout=8000){
          const {link}=await storedAccount()
          return testDelivery(link.device,person,AbortSignal.timeout(timeout))
        },
        async pair(){return activePair((await storedAccount()).link)},
        async native(method){
          const {link}=await storedAccount()
          const pair=method==='start'?await activePair(link):undefined
          return window.Capacitor.Plugins.LinxBridge[method]({device:link.device,person,pair})
        },
        async dropProfile(){
          const current=await db.loadSettings()
          await db.saveSettings({...current,people:[{id:'other',name:'Проверка'}],activePerson:'other'})
        }
      }`,
    },
    jsx: 'automatic',
    format: 'iife',
    bundle: true,
    write: false,
    minify: true,
  })
  return bundle.outputFiles[0].text
}
