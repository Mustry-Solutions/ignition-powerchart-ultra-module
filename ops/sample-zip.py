#!/usr/bin/env python3
"""Write the release's sample project ZIP: sample/project as the gateway's project import takes
it, without the views that are there only for the e2e suite (each puts one edge case in front of
a test) and without their pages. Those stay in the repository, where the dev stack and the suite
use them; an integrator gets the example views the README describes.

Usage: ops/sample-zip.py path/to/PowerChart-Ultra-Sample-Project-x.y.z.zip
Exit 1, with why, when a view to leave out is missing, or when a page of the ZIP names a view the
ZIP does not have."""
import json
import os
import sys
import zipfile

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'sample', 'project')
VIEWS = 'com.inductiveautomation.perspective/views/'
PAGES = 'com.inductiveautomation.perspective/page-config/config.json'

# Views for the e2e suite only (see sample/tools/gen_views.py), left out of the release.
E2E_ONLY = ['Late', 'Limited', 'Listing', 'LongText', 'OwnRange', 'Pair', 'Pinned', 'Switch', 'Themed']


def files(root):
    """Each folder (its path ending in /, as zip -r writes it) and file below root, in order."""
    for d, dirs, names in os.walk(root):
        dirs.sort()
        rel = os.path.relpath(d, root).replace(os.sep, '/')
        if rel != '.':
            yield rel + '/', None
        for n in sorted(names):
            p = os.path.join(d, n)
            yield os.path.relpath(p, root).replace(os.sep, '/'), p


def kept(rel):
    return not any(rel.startswith(VIEWS + v + '/') for v in E2E_ONLY)


def main(out):
    have = {rel.split('/')[2] for rel, p in files(ROOT) if p and rel.startswith(VIEWS)}
    missing = [v for v in E2E_ONLY if v not in have]
    if missing:
        sys.exit('sample-zip: no such views to leave out: ' + ', '.join(missing))
    with open(os.path.join(ROOT, PAGES), encoding='utf-8') as f:
        config = json.load(f)
    config['pages'] = {url: p for url, p in config['pages'].items() if p.get('viewPath') not in E2E_ONLY}
    views = have - set(E2E_ONLY)
    unknown = sorted(url for url, p in config['pages'].items() if p.get('viewPath') not in views)
    if unknown:
        sys.exit('sample-zip: pages name views the ZIP does not have: ' + ', '.join(unknown))
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
        for rel, path in files(ROOT):
            if not kept(rel):
                continue
            if path is None:
                z.writestr(rel, '')
            elif rel == PAGES:
                z.writestr(rel, json.dumps(config, indent=2) + '\n')
            else:
                z.write(path, rel)
    print('%s: %d views (%s left out)' % (out, len(views), ', '.join(E2E_ONLY)))


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
