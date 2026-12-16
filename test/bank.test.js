import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'
const html=readFileSync('public/index.html','utf8')
const source=html.slice(html.indexOf('let imp=null'),html.indexOf('function impCard'))
const bank=vm.runInNewContext(source+';({csv,day,prepare,entries})')
test('quoted delimiters and decimal commas in bank statements',()=>{
 bank.prepare(bank.csv('Дата;Сумма;Описание\n01.03.2026;-12,34;"a,b,c,d,e,f,g"'))
 assert.equal(bank.entries()[0].a,1234)
 assert.equal(bank.entries()[0].note,'a,b,c,d,e,f,g')
})
test('bank dates respect leap years',()=>{
 assert.equal(bank.day('29.02.2025'),'')
 assert.equal(bank.day('29.02.2024'),'2024-02-29')
})
test('inline application parses',()=>new vm.Script(html.split('<script>')[1].split('</script>')[0]))
