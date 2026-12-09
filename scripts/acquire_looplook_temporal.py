#!/usr/bin/env python3
"""Acquire a prespecified ARCO ERA5 instant; never overwrite an existing run."""
import ctypes
import ctypes.util
import datetime as dt
import hashlib
import json
from pathlib import Path
import sys
import numpy as np
import requests

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT / 'results/looplook-temporal-20261107'
BASE = 'https://storage.googleapis.com/gcp-public-data-arco-era5/ar/full_37-1h-0p25deg-chunk-1.zarr-v3'
TIME = dt.datetime(2024, 1, 15, 12, tzinfo=dt.timezone.utc)
VARIABLES = {'msl': 'mean_sea_level_pressure', 'sp': 'surface_pressure'}


def digest(b):
    return hashlib.sha256(b).hexdigest()


def main():
    DEST.mkdir(parents=True, exist_ok=False)
    inputs = DEST / 'inputs'
    inputs.mkdir()
    records = []
    libname = ctypes.util.find_library('blosc')
    lib = ctypes.CDLL(libname)
    lib.blosc_decompress.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_size_t]
    lib.blosc_decompress.restype = ctypes.c_int

    def get(key):
        url = BASE + '/' + key
        response = requests.get(url, timeout=90)
        response.raise_for_status()
        b = response.content
        target = inputs / 'arco' / key
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open('xb') as f:
            f.write(b)
        record = {'url': url, 'retrievedAt': dt.datetime.now(dt.timezone.utc).isoformat(),
                  'path': str(target.relative_to(DEST)), 'bytes': len(b), 'sha256': digest(b),
                  'httpStatus': response.status_code,
                  'headers': {k: response.headers.get(k) for k in ['ETag', 'Last-Modified', 'x-goog-generation']}}
        records.append(record)
        with (DEST / 'retrievals.jsonl').open('a') as f:
            f.write(json.dumps(record) + '\n')
        return b

    def metadata(key):
        return json.loads(get(key))

    def decode(key, meta):
        assert meta['zarr_format'] == 2 and meta['order'] == 'C'
        assert meta['compressor']['id'] == 'blosc' and meta['filters'] is None
        b = get(key)
        n = int.from_bytes(b[4:8], 'little')
        source, target = ctypes.create_string_buffer(b), ctypes.create_string_buffer(n)
        assert lib.blosc_decompress(source, target, n) == n
        return np.frombuffer(target.raw, dtype=meta['dtype']).copy()

    try:
        global_attrs = metadata('.zattrs')
        coords = {}
        for name in ['latitude', 'longitude', 'time']:
            meta, attrs = metadata(name + '/.zarray'), metadata(name + '/.zattrs')
            if name == 'time':
                assert attrs['units'] == 'hours since 1900-01-01 00:00:00'
                index = int((TIME - dt.datetime(1900, 1, 1, tzinfo=dt.timezone.utc)).total_seconds() // 3600)
                chunk, offset = divmod(index, meta['chunks'][0])
                values = decode(f'time/{chunk}', meta)
                assert int(values[offset]) == index
            else:
                coords[name] = decode(name + '/0', meta)
        np.testing.assert_array_equal(coords['latitude'], np.arange(90, -90.25, -0.25, dtype=np.float32))
        np.testing.assert_array_equal(coords['longitude'], np.arange(0, 360, 0.25, dtype=np.float32))
        fields = []
        for short, variable in VARIABLES.items():
            meta, attrs = metadata(variable + '/.zarray'), metadata(variable + '/.zattrs')
            assert meta['chunks'] == [1, 721, 1440] and meta['shape'][1:] == [721, 1440]
            assert meta['dtype'] == '<f4' and attrs['units'] == 'Pa'
            assert attrs['_ARRAY_DIMENSIONS'] == ['time', 'latitude', 'longitude']
            array = decode(f'{variable}/{index}.0.0', meta).reshape(721, 1440)
            assert np.isfinite(array).all()
            csv_path = inputs / (short + '-20240115T1200Z.csv')
            # Preserve the exact promoted float32 value in JS Number as well.
            with csv_path.open('x') as f:
                np.savetxt(f, array, fmt='%.17g', delimiter=',')
            roundtrip = np.loadtxt(csv_path, delimiter=',', dtype=np.float32)
            np.testing.assert_array_equal(array.view(np.uint32), roundtrip.view(np.uint32))
            np.testing.assert_array_equal(array.astype(np.float64), np.loadtxt(csv_path, delimiter=','))
            fields.append({'dataset': short, 'variable': variable, 'validTime': TIME.isoformat(),
                           'csv': str(csv_path.relative_to(ROOT)), 'csvSha256': digest(csv_path.read_bytes()),
                           'decodedFloat32Sha256': digest(array.tobytes()), 'shape': [721, 1440],
                           'finiteSamples': int(np.isfinite(array).sum()), 'units': 'Pa',
                           'min': float(array.min()), 'max': float(array.max()), 'bitExactCsvRoundtrip': True})
        manifest = {'validTime': TIME.isoformat(), 'timeIndex': index, 'timeChunk': chunk, 'timeOffset': offset,
                    'source': BASE, 'sourceDocumentation': 'https://github.com/google-research/arco-era5#analysis-ready-data',
                    'providerRegridded': True, 'localResampling': False,
                    'provenance': 'ARCO ERA5 provider-regridded regular 0.25 degree data. Not asserted identical to CDS/Panoply exports. Original repository MSL timestamp remains unverified.',
                    'coordinateOrder': {'latitude': '90 to -90 by -0.25', 'longitude': '0 to 359.75 by 0.25'},
                    'globalAttributes': global_attrs, 'fields': fields, 'retrievals': records,
                    'scriptSha256': digest(Path(__file__).read_bytes()), 'libblosc': libname,
                    'python': sys.version, 'numpy': np.__version__, 'requests': requests.__version__}
        with (DEST / 'acquisition.json').open('x') as f:
            json.dump(manifest, f, indent=2)
        print(json.dumps({'acquired': fields, 'destination': str(DEST)}))
    except BaseException as exc:
        with (DEST / 'acquisition-failure.json').open('x') as f:
            json.dump({'error': repr(exc), 'retrieved': records}, f, indent=2)
        raise


if __name__ == '__main__':
    main()

# (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
