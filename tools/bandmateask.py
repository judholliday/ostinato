"""Sends the bandmate trial's requests to the AI provider set in the app: reads a JSON list of
{id, system, schema | pattern: {n, names}, prompt} on stdin, writes {id: {out, error, seconds}}.
Used by tools/bandmatetrial.mjs; four at a time."""
import json, sys, tempfile, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import ai_providers as providers  # noqa: E402
import serve  # noqa: E402


def ask(job):
    t = time.time()
    schema = job.get('schema') or serve.pattern_schema(job['pattern']['n'], job['pattern']['names'], False)
    with tempfile.TemporaryDirectory() as work:  # an empty folder: no project files or settings
        out, _, error = providers.run({'system_file': ROOT / 'tools' / job['system'], 'prompt': job['prompt'], 'schema': schema,
                                       'cwd': work, 'timeout': 240, 'no_result': 'No answer.'}, lambda ev: None)
    print(f"{job['id']}: {error or 'ok'} in {time.time() - t:.0f} s", file=sys.stderr, flush=True)
    return job['id'], {'out': out, 'error': error, 'seconds': round(time.time() - t)}


with ThreadPoolExecutor(4) as pool:
    print(json.dumps(dict(pool.map(ask, json.load(sys.stdin)))))
