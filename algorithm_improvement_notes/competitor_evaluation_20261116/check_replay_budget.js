'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const Conrec=require('../../src/core/conrec'),Replay=require('../../src/core/loopLook');
const {canonicalRing}=require('../../src/core/loopLookGraph');
const p=path.join(__dirname,'cases.json');
const c=JSON.parse(fs.readFileSync(p)).cases.find(c=>c.id==='sp-roi-q0.25');
const segments=new Conrec({normalizePoles:false,normalizeAntimeridian:false}).computeSegments(c.grid,[c.level]);
const maxStates=Number(process.argv[2]);
const start=performance.now();
const result=new Replay({maxStates}).addSegments(segments).snapshot({contextComplete:true,scalarSelection:'bounded-side'});
const keys=result.rings.map(r=>crypto.createHash('sha256').update(canonicalRing(r.points.map(p=>JSON.stringify([p.lon,p.lat])))).digest('hex')).sort();
console.log(JSON.stringify({case:c.id,maxStates,rings:result.rings.length,ringKeys:keys,exploration:result.exploration,
 elapsedMs:performance.now()-start,memory:process.memoryUsage(),
 note:'Diagnostic resource-cap sweep on complete input; not a competitor timing or an independent connectivity oracle.'}));

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
