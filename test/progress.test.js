import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'
const html=readFileSync('public/index.html','utf8')
function part(from,to){
 const start=html.indexOf(from),end=html.indexOf(to,start)
 assert.ok(start>=0&&end>start)
 return html.slice(start,end)
}
test('manual goal only completes after all steps, even on an active day',()=>{
 const goal={manual:true,stage:0,stages:[{days:1,steps:[{done:true},{done:false}]}]}
 const advance=vm.runInNewContext(part('function advance','function tickStep')+';advance',{stageDone:()=>1})
 advance(goal)
 assert.ok(!goal.finished)
 goal.stages[0].steps[1].done=true
 advance(goal)
 assert.equal(goal.finished,1)
})
test('paused timer ignores elapsed wall time',()=>{
 const timer={left:61500,end:0}
 const clock=vm.runInNewContext(part('const clock=','setInterval')+';clock',{timer})
 assert.equal(clock(),'1:02')
 delete timer.left
 assert.equal(clock(),'0:00')
})
test('history follows month and resets after removing its last entry',()=>{
 const ops=[{d:'2024-01-03'},{d:'2025-02-04'}]
 const month=vm.runInNewContext(part('const curMonth=','const monthName=')+';monthOps',{F:()=>({ops}),finMonth:'2024-01',key:()=>'2025-02-06'})
 assert.equal(month()[0].d,'2024-01-03')
 ops.shift()
 assert.equal(month()[0].d,'2025-02-04')
})
