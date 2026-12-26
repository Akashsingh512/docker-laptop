"""Helper tests. The helper keeps its settings and log in %APPDATA%\\MiniGadgetHelper, so before any test
loads it, APPDATA points at an empty temporary folder: tests never read or write the real settings or log."""
import os
import tempfile

if not os.environ.get('MG_TEST_APPDATA'):
    os.environ['MG_TEST_APPDATA'] = os.environ['APPDATA'] = tempfile.mkdtemp(prefix='mg-helper-test-')
