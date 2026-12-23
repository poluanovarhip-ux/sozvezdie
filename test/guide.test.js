import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'

const html=readFileSync('public/index.html','utf8')
function part(from,to){
 const start=html.indexOf(from),end=html.indexOf(to,start)
 assert.ok(start>=0&&end>start)
 return html.slice(start,end)
}

test('Выполненный первый шаг ручной цели даёт опыт только один раз',()=>{
 const goal={id:1,stage:0,manual:true,stages:[{steps:[{done:false}]}]}
 const task={id:1,manualGoal:1,title:'Первые слова',xp:15,s:'mind'}
 const st={done:{},tasks:[task]}
 const ctx={goals:()=>[goal],st,key:()=>1,log:d=>st.done[d]||[],timer:{id:1}}
 const toggle=vm.runInNewContext(part('function advance','function tickStep')+part('const doneToday=','function todayView')+';toggleTask',ctx)
 toggle(task)
 assert.equal(goal.finished,1)
 assert.equal(st.done[1].length,1)
 assert.equal(ctx.timer,null)
 toggle(task)
 assert.equal(goal.finished,0)
 assert.equal(goal.stages[0].steps[0].done,false)
 assert.equal(st.done[1].length,0)
})

test('Корректировка сохраняет историю, ручные дела и другие цели',()=>{
 const goal={id:5,stage:1}
 const st={introDone:1,planned:{},plan:{adjustId:5,tasks:[{title:'Новое',s:'mind'}]},
 tasks:[{id:1,ai:1,g:[5]},{id:2,ai:1,g:[5]},{id:3,g:[5]},{id:4,ai:1,g:[7]}]}
 const ctx={st,skip:[],key:()=>1,goals:()=>[goal],doneToday:id=>id===1,aiTask:t=>({...t,id:6,ai:1}),scrollTo(){}}
 vm.runInNewContext(part('function take(replace)','/* цели:')+';take(false)',ctx)
 assert.deepEqual(Array.from(st.tasks,t=>t.id),[1,3,4,6])
 assert.equal(st.tasks.at(-1).g[0],5)
 assert.equal(goal.stage,1)
 assert.equal(st.plan,null)
})

test('Внутренний перевод исключён из расходов и доходов',()=>{
 const sum=vm.runInNewContext(part('const sum=(l,t)','const saved=')+';sum')
 const ops=[{type:'in',a:200},{type:'out',a:30},{type:'transfer',a:90}]
 assert.equal(sum(ops,'in')-sum(ops,'out'),170)
})
