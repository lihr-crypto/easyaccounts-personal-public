import hashlib
import importlib.util
import json
from pathlib import Path
import sqlite3
import tarfile
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('cloud_prepare', Path(__file__).with_name('prepare.py'))
prepare_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(prepare_module)


class MigrationPreparationTests(unittest.TestCase):
    def fixture(self, root, currency='JPY'):
        snapshot = root / 'snapshot'
        snapshot.mkdir()
        (snapshot / 'data/bridge').mkdir(parents=True)
        db = sqlite3.connect(snapshot / 'data/bridge/drafts.sqlite')
        db.execute('CREATE TABLE budgets (month TEXT, amount INTEGER)')
        db.execute("INSERT INTO budgets VALUES ('2026-10', 190000)")
        db.commit()
        db.close()
        (snapshot / 'ledger.sql').write_text('CREATE TABLE example (id INT);')
        (snapshot / 'config.env').write_text('TRIAL_USERNAME=personal\nTRIAL_PASSWORD=old-password\nMOBILE_TOKEN=old-token\nDB_PASSWORD=old-db\n')
        manifest = {'format': 1, 'currency': currency, 'mysql': [], 'triggers': [],
                    'sqlite': prepare_module.sqlite_summary(snapshot / 'data/bridge/drafts.sqlite'),
                    'files': {str(p.relative_to(snapshot)): hashlib.sha256(p.read_bytes()).hexdigest()
                              for p in snapshot.rglob('*') if p.is_file()}}
        (snapshot / 'manifest.json').write_text(json.dumps(manifest))
        archive = root / 'backup.tar.gz'
        with tarfile.open(archive, 'w:gz') as file:
            file.add(snapshot, arcname='snapshot')
        return archive, snapshot

    def test_preserves_budget_and_login_rotates_ingress_and_never_deploys(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            archive, snapshot = self.fixture(root)
            output = root / 'bundle'
            result = prepare_module.prepare(archive, output)
            self.assertFalse(result['deployed_to_cloud'])
            self.assertEqual((snapshot / 'data/bridge/drafts.sqlite').read_bytes(),
                             (output / 'cloud/runtime/data/bridge/drafts.sqlite').read_bytes())
            env = (output / 'cloud/.env').read_text()
            self.assertIn('TRIAL_PASSWORD=old-password', env)
            self.assertNotIn('MOBILE_TOKEN=old-token', env)
            self.assertNotIn('DB_PASSWORD=old-db', env)
            self.assertEqual((output / 'cloud/.env').stat().st_mode & 0o777, 0o600)

    def test_refuses_cny_and_cleans_failed_preparation(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            archive, _ = self.fixture(root, 'CNY')
            with self.assertRaises(ValueError):
                prepare_module.prepare(archive, root / 'bundle')
            self.assertFalse((root / 'bundle').exists())

    def test_refuses_corrupted_sql_before_producing_bundle(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            archive, snapshot = self.fixture(root)
            (snapshot / 'ledger.sql').write_text('corrupt')
            with tarfile.open(archive, 'w:gz') as file:
                file.add(snapshot, arcname='snapshot')
            with self.assertRaises(ValueError):
                prepare_module.prepare(archive, root / 'bundle')

    def test_existing_destination_and_archive_links_are_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            archive, snapshot = self.fixture(root)
            output = root / 'bundle'
            output.mkdir()
            (output / 'keep').write_text('user data')
            with self.assertRaises(ValueError):
                prepare_module.prepare(archive, output)
            self.assertEqual((output / 'keep').read_text(), 'user data')
            with tarfile.open(archive, 'w:gz') as file:
                member = tarfile.TarInfo('snapshot/evil')
                member.type = tarfile.SYMTYPE
                member.linkname = '/etc/passwd'
                file.addfile(member)
            with self.assertRaises(ValueError):
                prepare_module.prepare(archive, root / 'other')


if __name__ == '__main__':
    unittest.main()
