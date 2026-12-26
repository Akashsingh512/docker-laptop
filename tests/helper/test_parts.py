"""The helper is split into parts (laptop-helper/parts/), one file per topic. These checks read the
source only (nothing is run), so they work on any computer:

* code that runs while a part loads (constants, class bodies, default values) only uses names from
  that part or a part above it
* every name used inside a function exists in some part (parts.link() shares them all once loaded),
  otherwise that button would fail with NameError only when someone presses it
* no name is defined in two parts (one would silently hide the other)
* the parts import each other in the listed order and the startup shortcut still points at helper.py
"""
import ast
import builtins
import os
import re
import symtable
import unittest


def read(path):
    with open(path, encoding='utf-8') as f:
        return f.read()

ROOT = os.path.join(os.path.dirname(__file__), '..', '..', 'laptop-helper')
PARTS = os.path.join(ROOT, 'parts')


def order():
    src = read(os.path.join(PARTS, '__init__.py'))
    return ast.literal_eval(re.search(r'ORDER = (\[.*?\])', src, re.S).group(1))


def source(name, analyse=False):
    s = read(os.path.join(PARTS, name + '.py'))
    # the last line (__all__ = [...]) only passes names on; its loop variable is not a real name
    return re.sub(r'^__all__ = .*$', '', s, flags=re.M) if analyse else s


def defined_here(name):
    """Names a part binds at its top level (functions, classes, assignments, imports)."""
    top = symtable.symtable(source(name, True), name + '.py', 'exec')
    return {s.get_name() for s in top.get_symbols()
            if s.is_assigned() or s.is_imported() or s.is_namespace()} - {'__all__'}


def used_globals(name):
    """(name, scope, at_load) for every name a part reads from the global scope.
    at_load is True for code that runs while the part loads (module level and class bodies)."""
    out = set()

    def walk(t, at_load):
        here = at_load and t.get_type() in ('module', 'class')
        for s in t.get_symbols():
            if s.is_referenced() and (t.get_type() == 'module' or s.is_global()):
                out.add((s.get_name(), t.get_name(), here))
        for c in t.get_children():
            walk(c, here)
    walk(symtable.symtable(source(name, True), name + '.py', 'exec'), True)
    return out


class HelperParts(unittest.TestCase):
    maxDiff = None

    def test_every_name_is_defined(self):
        base = set(dir(builtins)) | {'__file__', '__name__', '__doc__'}
        everywhere = base.union(*(defined_here(n) for n in order()))
        above, missing = set(base), []
        for name in order():
            above |= defined_here(name)
            for n, scope, at_load in sorted(used_globals(name)):
                if at_load and n not in above:
                    missing.append(f'{name}.py: {n} is used while loading ({scope}) but defined in a later part')
                elif n not in everywhere:
                    missing.append(f'{name}.py: {n} (used in {scope}) is not defined anywhere')
        self.assertEqual(missing, [])

    def test_no_name_defined_twice(self):
        where, twice = {}, []
        for name in order():
            for n in defined_here(name):
                if n in where:
                    twice.append(f'{n}: {where[n]}.py and {name}.py')
                where[n] = name
        self.assertEqual(twice, [])

    def test_chain_order(self):
        names = order()
        self.assertEqual(sorted(names), sorted(f[:-3] for f in os.listdir(PARTS) if f.endswith('.py') and f != '__init__.py'))
        for prev, name in zip(names, names[1:]):
            self.assertIn(f'from .{prev} import *', source(name), f'{name}.py should build on {prev}.py')
        for name in names:
            self.assertIn('__all__ = [n for n in dict(globals())', source(name), f'{name}.py must pass its names on')

    def test_entry_point(self):
        h = read(os.path.join(ROOT, 'helper.py'))
        self.assertIn('main()', h)
        self.assertIn("HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))", source('base'))
        self.assertNotIn('os.path.abspath(__file__)', source('run'), 'the startup shortcut must point at helper.py')


if __name__ == '__main__':
    unittest.main()
