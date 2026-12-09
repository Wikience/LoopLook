import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {fileURLToPath,pathToFileURL} from 'node:url';
const directory=path.dirname(fileURLToPath(import.meta.url));
const root=path.resolve(directory,'../..');
const modulePath=path.join(root,'vendor/d3/node_modules/d3-contour/src/index.js');
const {contours}=await import(pathToFileURL(modulePath));
const manifest=JSON.parse(fs.readFileSync(path.join(directory,'cases.json')));
const outputs=[];
for(const c of manifest.cases){
 const h=c.grid.length,w=c.grid[0].length;
 const values=c.grid.flat();
 const make=contours().size([w,h]).smooth(true);
 const trials=[]; let geometry;
 for(let rep=-manifest.warmups;rep<manifest.repetitions;rep++){
  const start=performance.now();
  const result=make.contour(values,c.level);
  const operationMs=performance.now()-start;
  if(rep===0)geometry=result;
  if(rep>0)assert.deepEqual(result,geometry,`${c.id}: native extraction repeatability`);
  if(rep>=0)trials.push({operationMs});
 }
 const masked=values.map((v,i)=>Math.floor(i/w)<c.tileSize&&i%w<c.tileSize?v:NaN);
 outputs.push({case:c.id,geometry,trials,partialFirstTile:make.contour(masked,c.level)});
 console.log(c.id);
}
fs.writeFileSync(path.join(directory,'d3-native-results.json'),JSON.stringify({version:'4.0.2',node:process.version,
 casesSha256:crypto.createHash('sha256').update(fs.readFileSync(path.join(directory,'cases.json'))).digest('hex'),
 sourceSha256:crypto.createHash('sha256').update(fs.readFileSync(fileURLToPath(import.meta.url))).digest('hex'),
 semantics:'Native public contours.contour call on each full grid, smooth=true. Complete threshold-region MultiPolygon. Output sample centres are offset by +0.5 relative to input grid indices; subtract 0.5 for spatial comparisons. Partial probe supplies unknown samples as NaN, which native d3 treats as below threshold, not unknown support. Calls reconstruct; no retained cross-call fragment state.',outputs},null,2)+'\n');

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
