#!/usr/bin/python3
"""Actual installed GDAL API; full reconstruction, not retained arbitrary-tile updates."""
import json, pathlib, time, hashlib, platform
import numpy as np
from osgeo import gdal, ogr
ROOT=pathlib.Path(__file__).resolve().parent
protocol=json.loads((ROOT/'cases.json').read_text())
gdal.UseExceptions()

def extract(grid, level, polygon):
    values=np.asarray(grid,dtype=np.float64)
    missing=~np.isfinite(values)
    values=np.where(missing,-1e308,values)
    ds=gdal.GetDriverByName('MEM').Create('',values.shape[1],values.shape[0],1,gdal.GDT_Float64)
    ds.SetGeoTransform((-.5,1,0,-.5,0,1))
    ds.GetRasterBand(1).WriteArray(values)
    ds.GetRasterBand(1).SetNoDataValue(-1e308)
    out=ogr.GetDriverByName('Memory').CreateDataSource('')
    layer=out.CreateLayer('contours',geom_type=ogr.wkbMultiPolygon if polygon else ogr.wkbLineString)
    for name in ('min','max'):layer.CreateField(ogr.FieldDefn(name,ogr.OFTReal))
    options=[f'FIXED_LEVELS={level:.17g}','NODATA=-1e308']
    options+=['POLYGONIZE=YES','ELEV_FIELD_MIN=0','ELEV_FIELD_MAX=1'] if polygon else ['ELEV_FIELD=0']
    begin=time.perf_counter_ns()
    gdal.ContourGenerateEx(ds.GetRasterBand(1),layer,options=options)
    operation_ms=(time.perf_counter_ns()-begin)/1e6
    begin=time.perf_counter_ns()
    features=[]
    for f in layer:
        g=f.GetGeometryRef()
        features.append({'geometry':json.loads(g.ExportToJson()),'min':f.GetField(0),'max':f.GetField(1),
            'valid':bool(g.IsValid()) if polygon else None})
    materialize_ms=(time.perf_counter_ns()-begin)/1e6
    return {'operationMs':operation_ms,'materializeMs':materialize_ms,'features':features}

outputs=[]
for c in protocol['cases']:
    result={'case':c['id'],'modes':{}}
    for mode in ('lines','polygon-bands'):
        trials=[]; reference=None
        for rep in range(-protocol['warmups'],protocol['repetitions']):
            value=extract(c['grid'],c['level'],mode=='polygon-bands')
            if rep>=0:trials.append({k:value[k] for k in ('operationMs','materializeMs')})
            if rep==0:reference=value['features']
            elif rep>0:
                assert reference==value['features'], (c['id'],mode,'non-deterministic repeated native extraction')
        result['modes'][mode]={'features':reference,'trials':trials}
    # Native NoData behavior on the identical 2D tile-arrival mask, not tile-local
    # contours unioned or a claim of persistent GDAL output revision.
    h,w=len(c['grid']),len(c['grid'][0]);z=c['tileSize']
    partial=[[v if y<z and x<z else None for x,v in enumerate(row)] for y,row in enumerate(c['grid'])]
    result['partialFirstTile']=extract(partial,c['level'],True)
    outputs.append(result)
    print(c['id'],flush=True)
output={'version':gdal.VersionInfo('--version'),'python':platform.python_version(),'numpy':np.__version__,
 'casesSha256':hashlib.sha256((ROOT/'cases.json').read_bytes()).hexdigest(),
 'sourceSha256':hashlib.sha256(pathlib.Path(__file__).read_bytes()).hexdigest(),
 'semantics':'Native complete-grid API, full reconstruction per call. Both polygon bands retained with actual min/max fields. NoData first-tile probe explicitly treats absent samples as NoData, not unknown future data. Coordinate pixel centres aligned to grid indices.',
 'outputs':outputs}
(ROOT/'gdal-native-results.json').write_text(json.dumps(output,indent=2)+'\n')

# (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
