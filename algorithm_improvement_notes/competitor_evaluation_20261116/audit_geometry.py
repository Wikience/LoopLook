#!/usr/bin/env python3
"""Independent GEOS validity checks; never repairs benchmark geometry."""
import hashlib,json,pathlib
from shapely.geometry import Polygon,shape
from shapely.validation import explain_validity
import shapely
HERE=pathlib.Path(__file__).resolve().parent
assembly=json.loads((HERE/'assembly-geometry.json').read_text())
summary=json.loads((HERE/'assembly-results.json').read_text())
lookup={(o['case'],o['order'],s['step']):(s) for o in summary['outputs'] for s in o['states']}
errors=[]; checked=0; aggregate={name:{'invalid':0,'rings':0,'statesWithInvalid':0} for name in ('looplook','d3','gdal')}
for row in assembly:
    expected=lookup[(row['case'],row['order'],row['step'])]
    for name in ('looplook','d3','gdal'):
        invalid=[]
        for ring in row[name]:
            p=Polygon(ring)
            if not p.is_valid:
                invalid.append(explain_validity(p))
            checked+=1
        assert len(invalid)==expected[name]['invalid'],(row['case'],row['order'],row['step'],name,'JSTS/GEOS disagreement')
        aggregate[name]['rings']+=len(row[name]);aggregate[name]['invalid']+=len(invalid)
        aggregate[name]['statesWithInvalid']+=bool(invalid)
        if invalid:errors.append({'case':row['case'],'order':row['order'],'step':row['step'],'method':name,'errors':invalid})
native=[]
for row in json.loads((HERE/'d3-native-results.json').read_text())['outputs']:
    p=shape(row['geometry'])
    native.append({'case':row['case'],'valid':p.is_valid,'reason':explain_validity(p),
        'individualInvalidPolygons':sum(not part.is_valid for part in p.geoms)})
result={'checker':'Shapely '+shapely.__version__,'geos':shapely.geos_version_string,'ringsChecked':checked,
    'aggregate':aggregate,'nativeD3':native,'errors':errors,
    'assemblyGeometrySha256':hashlib.sha256((HERE/'assembly-geometry.json').read_bytes()).hexdigest(),
    'scope':'Independent OGC validity check only; ring validity is not a scientific connectivity oracle. No buffer(0), make_valid, simplification, snapping, or union repair.'}
(HERE/'geometry-audit.json').write_text(json.dumps(result,indent=2)+'\n')
print(json.dumps({'ringsChecked':checked,'aggregate':aggregate},indent=2))

# (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
