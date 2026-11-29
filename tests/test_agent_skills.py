"""Unit tests for the agent skills in .agents/skills and the links that Claude Code and Codex read."""
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SKILLS = ROOT / '.agents/skills'
SPEC_ROOT_SCRIPT = SKILLS / 'superspec/scripts/spec-root.sh'
KEY = re.compile(r'^([A-Za-z][\w-]*):(.*)$')


def front_matter(text):
    """Returns the top-level keys of the YAML front matter. A block scalar (>-, |) becomes one string."""
    lines = text.splitlines()
    if not lines or lines[0] != '---' or '---' not in lines[1:]:
        return {}
    end = lines.index('---', 1)
    fields, key = {}, None
    for line in lines[1:end]:
        match = KEY.match(line)
        if match:
            key, value = match.group(1), match.group(2).strip()
            fields[key] = '' if value in ('>', '>-', '|', '|-') else value.strip('\'"')
        elif key and line.startswith(' '):
            fields[key] = (fields[key] + ' ' + line.strip()).strip()
    return fields


def skill_folders():
    return sorted(path for path in SKILLS.iterdir() if path.is_dir())


class SkillLinksTest(unittest.TestCase):
    """Claude Code reads .claude/skills. Codex reads .agents/skills and .codex/skills. Both links point at .agents/skills."""

    def test_each_link_is_relative_and_points_at_the_skills_folder(self):
        for link in ('.claude/skills', '.codex/skills'):
            path = ROOT / link
            with self.subTest(link=link):
                self.assertTrue(path.is_symlink(), f'{link} must be a symlink')
                self.assertEqual(os.readlink(path), '../.agents/skills')
                self.assertEqual(path.resolve(), SKILLS.resolve())


class SkillFilesTest(unittest.TestCase):
    """Each skill folder holds a SKILL.md with the front matter that Claude Code and Codex need."""

    def test_the_skills_folder_has_skills(self):
        self.assertGreaterEqual(len(skill_folders()), 5)

    def test_each_skill_has_a_name_and_a_description(self):
        for folder in skill_folders():
            with self.subTest(skill=folder.name):
                skill = folder / 'SKILL.md'
                self.assertTrue(skill.is_file(), f'{folder.name} has no SKILL.md')
                text = skill.read_text(encoding='utf-8')
                self.assertTrue(text.startswith('---\n'), 'the front matter must start on the first line')
                fields = front_matter(text)
                self.assertEqual(fields.get('name'), folder.name)
                self.assertRegex(fields['name'], r'^[a-z0-9]+(-[a-z0-9]+)*$')
                self.assertLessEqual(len(fields['name']), 64)
                description = fields.get('description', '')
                self.assertTrue(description, 'the description is empty')
                self.assertLessEqual(len(description), 1024, 'the Agent Skills format allows 1024 characters')

    def test_the_copies_of_the_spec_root_script_match(self):
        copies = sorted(SKILLS.glob('*/scripts/spec-root.sh'))
        self.assertGreaterEqual(len(copies), 4)
        source = SPEC_ROOT_SCRIPT.read_bytes()
        for copy in copies:
            with self.subTest(copy=str(copy.relative_to(ROOT))):
                self.assertEqual(copy.read_bytes(), source)
                self.assertTrue(os.access(copy, os.X_OK), 'the script must be executable')


class SpecRootTest(unittest.TestCase):
    """spec-root.sh picks docs/specs in the repository root, and the folder outside the repository when it is missing."""

    def run_script(self, cwd, home):
        git = {'GIT_CONFIG_GLOBAL': os.devnull, 'GIT_CONFIG_NOSYSTEM': '1'}
        result = subprocess.run(['bash', str(SPEC_ROOT_SCRIPT)], cwd=cwd, capture_output=True, text=True,
                                env={**os.environ, **git, 'HOME': str(home)}, check=True)
        return result.stdout.strip()

    def make_repo(self, folder, origin):
        repo = Path(folder) / 'checkout'
        repo.mkdir()
        subprocess.run(['git', 'init', '-q', str(repo)], check=True)
        subprocess.run(['git', '-C', str(repo), 'remote', 'add', 'origin', origin], check=True)
        return repo

    def test_a_repository_with_docs_specs_uses_it_from_any_subfolder(self):
        with tempfile.TemporaryDirectory() as folder:
            repo = self.make_repo(folder, 'https://github.com/example-owner/example-repo.git')
            (repo / 'docs/specs').mkdir(parents=True)
            (repo / 'app').mkdir()
            spec_root = self.run_script(repo / 'app', Path(folder) / 'home')
            self.assertEqual(Path(spec_root).resolve(), (repo / 'docs/specs').resolve())
            self.assertFalse((Path(folder) / 'home/.superspec').exists())

    def test_a_repository_without_docs_specs_uses_the_folder_outside_it(self):
        with tempfile.TemporaryDirectory() as folder:
            repo = self.make_repo(folder, 'git@github.com:example-owner/example-repo.git')
            home = Path(folder) / 'home'
            spec_root = self.run_script(repo, home)
            self.assertEqual(spec_root, str(home / '.superspec/projects/example-repo/specs'))
            self.assertTrue(Path(spec_root).is_dir())

    def test_a_symlinked_or_ignored_docs_specs_uses_the_folder_outside_it(self):
        """A private copy can link docs/specs to a folder outside the repository. Its specs stay out of git."""
        for case in ('symlink', 'docs/specs/', 'docs/specs/*/', 'docs/specs/issue-*/', 'docs/specs/**/00-*.md'):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as folder:
                repo = self.make_repo(folder, 'https://github.com/example-owner/example-repo.git')
                (repo / 'docs').mkdir()
                if case == 'symlink':
                    (Path(folder) / 'elsewhere').mkdir()
                    (repo / 'docs/specs').symlink_to(Path(folder) / 'elsewhere')
                else:
                    (repo / 'docs/specs').mkdir()
                    (repo / '.gitignore').write_text(case + '\n')
                home = Path(folder) / 'home'
                self.assertEqual(self.run_script(repo, home), str(home / '.superspec/projects/example-repo/specs'))


if __name__ == '__main__':
    unittest.main()
