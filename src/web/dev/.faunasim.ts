import { bareWorld } from '../../../tests/helpers.ts'
import { FaunaLife } from '../three/surface/faunaLife.ts'
import { rosterFor } from '../three/surface/faunaRoster.ts'
import { buildBody } from '../three/surface/faunaBodies.ts'
const w = bareWorld({ level: 4, size: 40 }), home = w.planet.regions[0]!.cells.length
const mk=(name:string,guild:any,bodyPlan:any,kg:number,pop:number,prey:number[]=[])=>w.species.create((id)=>({id,name,guild,parentId:0,originTick:0,extinctTick:-1,marine:false,bodyMassKg:kg,prey,biomes:['temperate_forest'],tempMin:-20,tempMax:30,growth:.3,mobility:.7,aggression:.2,domesticable:false,domesticatedTick:-1,pop:Float32Array.from([pop*home/600,0]),look:{bodyPlan,size:1,color:0x8a5f3c,accent:0xd9c6a4,horns:.4,tail:.4,mane:0}} as any))
mk('cattle','grazer','quadruped',600,9e4); mk('wolf','predator','quadruped',40,3000,[1,2]); mk('hare','small_mammal','rodent',3,9e5); mk('sparrow','bird','bird',.04,3e7); mk('goose','bird','bird',3.4,4e5); mk('eagle','apex','bird',4.6,9000)
const field:any={cell:0,extent:1500,seaY:-50,heightAt:(x:number,z:number)=>2*Math.sin(x*.02),waterAt:()=>-Infinity,sample:()=>({biome:8,forest:.3,vegetation:.6,moisture:.5,snow:0,farmed:0,temp:15,river:0}),walkable:()=>true}
const layout:any={settlementId:1,radius:60,center:{x:0,z:0},buildings:[],roads:[],walls:null,fields:[],plazas:[]}
const place={world:w,cell:w.settlements.get(1)!.cell,settlementId:1,field,layout}, roster=rosterFor(place,340), life=new FaunaLife(place); let n=0
for(const e of roster){life.add(e,buildBody(e.species),()=>n++); life.setCount(e)}
const N=60*900, top:Record<string,number>={}; let t=0; const prev:number[][]=[]; let jumps=0,air=0,birds=0
for(let i=0;i<N;i++){t+=1/60; life.update(1/60,t,7+i/N*3,i>N*.8&&i<N*.9?1:0,i>N/2?8:0,{x:80,y:10,z:0}); if(i===0)for(const g of life.groups)for(const a of g.animals)a.lod=0
 let k=0; for(const g of life.groups)for(const a of g.animals){const q=prev[k]; if(q&&a.on&&i>2){const d=Math.hypot(a.x-q[0]!,a.y-q[1]!,a.z-q[2]!)*60; const nm=g.entry.species.name; top[nm]=Math.max(top[nm]??0,d); if(d>60){jumps++; if(jumps%40===1)console.log(nm,d.toFixed(0),'air',a.air.toFixed(3),'up',g.airborne,'t',(i/60).toFixed(1),'dy',(a.y-q[1]!).toFixed(2))} if(g.entry.way==='flock'&&i%60===0){birds++;air+=a.air}} prev[k]=[a.x,a.y,a.z];k++}}
console.log('top speed m/s',top,{jumps,airShare:(air/birds).toFixed(2)})
