#!/usr/bin/python3
"""Apply the unchanged direct-OGR failure probe to the broader frozen corpus."""
from pathlib import Path

here = Path(__file__).resolve().parent
original = here.parent / 'pipeline/probe_gdal_partial_validity.py'
source = original.read_text()
anchor = "(HERE.parent / 'cases.json')"
assert source.count(anchor) == 1
source = source.replace(anchor, "(HERE / 'cases.json')")
# __file__ intentionally selects this directory for fixtures and new evidence;
# no prior probe or result is overwritten. Native extraction is unchanged.
exec(compile(source, str(original), 'exec'), {'__file__': str(Path(__file__).resolve()), '__name__': '__main__'})

# (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
