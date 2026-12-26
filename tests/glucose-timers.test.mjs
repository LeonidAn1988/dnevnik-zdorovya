import {createGlucoseTimer,glucoseTimerReminder,glucoseTimerEntry,glucoseTimerStates,toJson,parseJson} from './build/api.mjs'
export function run(){
 let failures=0;const check=(name,ok)=>{console.log(`  ${ok?'ok  ':'FAIL'} ${name}`);if(!ok)failures++}
 const now=new Date(2026,9,25,1,30).getTime(),a=createGlucoseTimer('p1',now,[])
 check('ровно два прошедших часа, включая перевод часов',a.dueAt-now===7200000)
 check('двойное нажатие не создаёт второй таймер',createGlucoseTimer('p1',now+1,[a])===a)
 const b=createGlucoseTimer('p2',now,[a]);check('у другого человека отдельный ID',b.id!==a.id&&b.person==='p2')
 check('отмена допускает новый таймер',createGlucoseTimer('p1',now+1,[{...a,cancelledAt:now}]).id!==a.id)
 const r=glucoseTimerReminder(a,'Я');check('уведомление открывает сахар нужного человека',r.kind==='glucose'&&r.person==='p1'&&r.at===a.dueAt&&!r.markable&&r.body.includes('Я'))
 check('запись ленты имеет тот же срок и владельца',glucoseTimerEntry(a).at===a.dueAt&&glucoseTimerEntry(a).person==='p1')
 const json=toJson({measurements:[],medicines:[],regimens:[],labs:[],tombstones:[],settings:{people:[{id:'p1',name:'Я'}],glucoseTimers:[a]}})
 check('локальный таймер не попадает в экспорт',JSON.parse(json).settings.people[0].id==='p1'&&!JSON.parse(json).settings.glucoseTimers)
 const incoming=JSON.parse(json);incoming.settings.glucoseTimers=[a];check('чужой таймер не восстанавливается из импортированной копии',!parseJson(JSON.stringify(incoming)).settings.glucoseTimers)
 const due = new Date(2026, 7, 15, 10, 30, 45).getTime()
 const t = { ...a, startedAt: due - 7200000, dueAt: due }
 const exact = { id: 'm', kind: 'glucose', context: 'after-meal', ts: due - 39000, person: 'p1', mmol: 6.2 }
 const late = { ...exact, id: 'n', ts: due + 60000 }
 const linked = { ...t, linkedReadingId: 'n' }
 const resolve = (timers, readings, time = due + 120000) => glucoseTimerStates(timers, readings, 'p1', time)
 check('до секунды сигнала отсчёт ещё идёт', !resolve([t], [exact], due - 1)[0].reading)
 check('совпадает минута, даже если секунды разные', resolve([t], [exact], due)[0].reading === exact)
 check('та же кнопка прибора не перекрывает явное имя', !resolve([t], [{ ...exact, person: 'p2' }])[0].reading)
 check('запись без имени, отобранная по кнопке, сохраняет соответствие', !!resolve([t], [{ ...exact, person: undefined }])[0].reading)
 check('иной контекст, давление и замер из будущего исключены',
   !resolve([t], [{ ...exact, context: 'fasting' }, { ...exact, kind: 'bp' }, { ...exact, ts: due + 1 }], due)[0].reading)
 check('отмена важнее дубля таймера, чужой не показываем',
   !resolve([t, { ...t, cancelledAt: 0 }, { ...b, dueAt: due }], [exact]).length)
 check('дубликат одного таймера даёт одну задачу', resolve([t, t], [exact]).length === 1)
 check('два таймера и дубль одного замера — только одно выполнение',
   resolve([t, { ...t, id: 'other' }], [exact, { ...exact }]).filter(s => s.reading).length === 1)
 const offered = resolve([t], [late])[0]
 check('другая минута требует ручной привязки', !offered.reading && offered.candidate === late)
 const confirmed = resolve([linked], [late])[0]
 check('явная связь не меняет время', confirmed.linked && confirmed.reading === late && late.ts === due + 60000)
 check('удаление, смена момента или перенос назад возвращают задачу',
   [[], [{ ...late, context: 'fasting' }], [{ ...late, ts: due - 120000 }]].every(rows => !resolve([linked], rows)[0].reading))
 check('другая дата и ещё не наступившее время связи не засчитываются',
   !resolve([linked], [late], due)[0].reading && !resolve([linked], [{ ...late, ts: due + 86400000 }], due + 86400000)[0].reading)
 const adjacent = { ...t, id: 'other', dueAt: late.ts }
 const beforeSignal = resolve([linked, { ...adjacent, dueAt: late.ts + 5000 }], [late], late.ts)
 check('до секунды сигнала совпадение не предлагают предыдущему таймеру',
   beforeSignal.every(s => !s.reading && !s.candidate))
 for (const timers of [[adjacent, linked], [linked, adjacent]]) {
   const pair = resolve(timers, [late])
   check('точная минута важнее связи независимо от порядка ' + timers[0].id,
     pair[1].reading === late && !pair[0].reading && !pair[0].candidate)
 }
 return failures
}
