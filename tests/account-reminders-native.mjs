// No connected device. The native decision code receives an actual WebView plan.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { buildSync } from 'esbuild'

const pkg='io.github.leonidan1988.omronbp'
const source=join('android/app/src/main/java', ...pkg.split('.'), 'AccountReminderDiff.java')
const json=process.env.ONLINE_JSON_JAR || '/Applications/Android Studio.app/Contents/plugins/grazie/lib/org.json-json.jar'
assert.ok(existsSync(json),'Set ONLINE_JSON_JAR to the local org.json JAR')
const bundle=buildSync({
  stdin:{contents:`export {backgroundDoses} from './src/account/backgroundReminders'`,resolveDir:process.cwd()},
  write:false, bundle:true, platform:'node', format:'esm',
})
const {backgroundDoses}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'))
const day=new Date(2026,7,15).getTime()
const normal = ['08:00', '12:00']
const early = ['07:00', ...normal]
const midnight = ['23:59']
function at(times, hour, minute, repeat = true) {
  const now = new Date(day)
  now.setHours(hour, minute)
  return backgroundDoses({
    medicines:[{id:'m',name:'Тест',dose:'',doseUnit:'piece',stockUnit:'piece',expires:null}],
    regimens:[{id:'c',person:'p',medicineId:'m',since:day,times,perTime:2}],
  },{people:[{id:'p',name:'Первый'}],remindersOn:true,remindersRepeat:repeat,reminderSound:'system'},now.getTime())
}
const plan = at(normal, 9, 0)
const changes = {
  initial: at(normal, 7, 59),
  earlier: at(early, 7, 59),
  inserted: at(early, 8, 3),
  removed: at(normal, 8, 3),
  silent: at(normal, 8, 3, false),
  late: at(midnight, 23, 58),
  after: at(midnight, 24, 3),
  afterSilent: at(midnight, 24, 3, false),
}
assert.ok(plan.alive.length===1 && plan.wanted.length>8)
const temp=mkdtempSync(join(tmpdir(),'diary-plan-'))
try {
  execFileSync('javac',['--release','21','-Xlint:all','-Werror','-cp',json,'-d',temp,
    source,'tests/online-native/AccountReminderTest.java'],{stdio:'inherit'})
  execFileSync('java',['-ea','-cp',[temp,json].join(delimiter),pkg+'.AccountReminderTest'],
    {input:JSON.stringify({ plan, changes }),stdio:['pipe','inherit','inherit']})
} finally {rmSync(temp,{recursive:true,force:true})}
