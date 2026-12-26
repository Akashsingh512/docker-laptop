"""The laptop helper, in parts: one file per topic. helper.py starts it.

Each part starts with "from .<part above> import *", so while it loads it can use everything defined
above it, like reading one long file from the top. Once all parts have loaded, link() gives every part
every name, so a function in one part can call a function from a later part, just as it could when
this was one file. (Nothing rebinds a shared name after loading, so the parts always agree.)
tests/helper/test_parts.py checks both rules.
"""
ORDER = ['base', 'secure', 'inputs', 'stats', 'browser', 'media', 'windows', 'screen', 'volume', 'events', 'camera', 'music', 'apps', 'voicenotes', 'notes', 'quick', 'actions', 'server', 'run']


def link():
    import sys
    mods = [sys.modules[__name__ + '.' + n] for n in ORDER]
    shared = {}
    for m in mods:
        shared.update({k: v for k, v in vars(m).items() if not k.startswith('__')})
    for m in mods:
        for k, v in shared.items():
            vars(m).setdefault(k, v)
