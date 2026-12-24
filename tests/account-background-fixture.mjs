import { build } from 'esbuild'

// Only for isolated test profiles. Avoid passing a copy of the account key or
// a raw device credential out of the WebView.
export async function makeFixture() {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
      import { webStorage as db } from './src/platform/web/storage'
      import { DEFAULT_SETTINGS } from './src/db/store'
      import { storedAccount, updateAccount, captureAccount } from './src/platform/web/account'
      import { createAccount, joinAccount, inviteDevice, revokePeer, leaveAccount } from './src/account/transport'
      import { exchange } from './src/account/sync'
      import { markTakenAt, setLeft } from './src/logic/medicines'
      import { dosings } from './src/logic/regimen'
      const day = new Date().setHours(0,0,0,0)
      const person = 'mock-person'
      async function seed(owner) {
        if (await storedAccount()) throw Error('Expected an empty test context')
        const id = owner ? person : (await db.loadSettings())?.people?.[0]?.id ?? 'placeholder'
        await db.saveSettings({...DEFAULT_SETTINGS, people:[{ id,name:owner?'Фоновая проверка':'Я' }],
          activePerson:id, onboarded:true, identityConfirmed:true, guideOffered:true, theme:owner?'dark':'light'})
        if (!owner) return
        await db.putMedicine({id:'m',name:'Тестовая коробка',dose:'1',left:10,expires:null,leftAt:day,stockUpdatedAt:day},false)
        await db.putRegimen({id:'r',person,medicineId:'m',since:day,perTime:1,times:['08:00','20:00'],scheduleUpdatedAt:day},false)
        await db.importCgmHistory(person, {sensor:'mock',source:'juggluco-tsv',format:1,unit:'mg/dL',
          samples:[{minute:5,measuredAt:day,offsetMinutes:180,value:100,rate:null,trend:'Flat'}]})
      }
      async function reconcile(approve=false) {
        const state = await storedAccount()
        const signal = new AbortController().signal
        let result = await exchange(state,signal)
        if (approve && result.kind === 'review') {
          const pending=result.pending
          const choices=Object.fromEntries(pending.review.conflicts.map(c => [c.key,'remote']))
          result=await exchange(state,signal,undefined,pending,{review:pending.review,choices})
        }
        return result.kind
      }
      async function connect(endpoint,secret,owner) {
        await seed(owner)
        const link=await (owner?createAccount:joinAccount)(endpoint,secret)
        if (!(await updateAccount(null,{link,base:null,revision:0,pendingJoin:!owner}))) throw Error('Already paired')
        if (owner && await reconcile()!=='done') throw Error('Initial upload')
        return link.device
      }
      async function edit(kind,value) {
        const {data,state}=await captureAccount()
        const [box]=data.medicines, [course]=data.regimens
        if (kind==='name') return db.putMedicine({...box,name:value})
        if (kind==='stock') return db.putMedicine(setLeft(box,value,day+36000000+value))
        if (kind==='slot') return db.putRegimen({...course,times:['08:00',value],scheduleUpdatedAt:Date.now()})
        if (kind==='take') {
          const stamp=day+28800000
          const update=markTakenAt(box,course,dosings(data.medicines,data.regimens),stamp,stamp+100)
          return db.putIntake(update.regimen,update.box,{medicine:box,expected:course})
        }
        if (kind==='leave' || kind==='revoke') return updateAccount(state,{...state,[kind==='leave'?'closing':'pendingRevocation']:true})
        throw Error('Unknown edit')
      }
      async function inspect() {
        const {data,state}=await captureAccount()
        return {revision:state?.revision ?? null, name:data.medicines[0]?.name, left:data.medicines[0]?.left,
          slot:data.regimens[0]?.times[1],taken:data.regimens[0]?.taken?.length ?? 0,
          sensor:data.cgmSamples.length, theme:(await db.loadSettings()).theme}
      }
      window.diaryFixture={connect,reconcile,edit,inspect,invite:async()=>inviteDevice((await storedAccount()).link),
        revoke:async()=>revokePeer((await storedAccount()).link),remove:async()=>leaveAccount((await storedAccount()).link)}
      `,
    },
    format: 'iife',
    bundle: true,
    write: false,
    minify: true,
  })
  return bundle.outputFiles[0].text
}
