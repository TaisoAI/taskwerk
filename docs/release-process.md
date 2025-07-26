# Taskwerk Release Process

## Overview

The release process is now split into two phases to prevent synchronization issues between GitHub releases and npm packages.

## Commands

### 1. `npm run run-ci` - Pre-release Validation

This command:
- Runs local build and tests
- Pushes to main to trigger CI (if on main branch)
- Ensures your code is ready for release

Use this when:
- You want to validate your changes before releasing
- You need to ensure CI passes before creating a release

### 2. `npm run publish-release` - Publish Release

This command:
- Verifies CI has passed for current commit
- Creates git tag with release notes
- Triggers the release workflow (GitHub release + npm publish)

Use this when:
- CI has passed and you're ready to publish
- You want to create a coordinated GitHub + npm release

## Recommended Workflow

### For a New Release:

1. **Prepare your release**:
   ```bash
   # Ensure you're on main
   git checkout main
   git pull origin main
   
   # Update version (if needed)
   npm version patch  # or minor/major
   git add package.json package-lock.json
   git commit -m "chore: bump version to X.Y.Z"
   ```

2. **Validate with CI**:
   ```bash
   npm run run-ci
   ```
   This will:
   - Build locally
   - Run tests locally
   - Push to trigger CI
   
   Wait for CI to pass.

3. **Publish the release**:
   ```bash
   npm run publish-release
   ```
   This will:
   - Verify CI passed
   - Ask for release notes
   - Create and push tag
   - Trigger release workflow

## Why Two Steps?

The previous `make-release` command tried to do everything at once:
- Build, test, commit, push, wait for CI, tag, release

This caused issues when:
- CI failed after local tests passed
- Version conflicts between local changes and release workflow
- GitHub releases got out of sync with npm

The new approach:
- **Phase 1**: Validate everything is ready (run-ci)
- **Phase 2**: Create the actual release (publish-release)

This ensures:
- No surprises from CI failures after committing
- GitHub and npm releases stay in sync
- You can fix issues without partially completed releases

## Troubleshooting

### CI fails after local tests pass

This usually happens due to:
- Environment differences (Node version, OS)
- Test isolation issues
- Timing/race conditions

Solution:
1. Check CI logs: `npm run ci:logs`
2. Fix the issues
3. Push fixes and re-run `npm run run-ci`

### Partial release (npm published but no GitHub release)

If you have a version on npm but not on GitHub:
```bash
npm run publish-release
```
It will detect the partial release and complete it.

### Emergency release without CI

If you absolutely must release without CI (not recommended):
1. Create tag manually: `git tag -a vX.Y.Z -m "Release vX.Y.Z"`
2. Push tag: `git push origin vX.Y.Z`
3. The release workflow will handle the rest

## Legacy Command

`npm run make-release` - The original all-in-one command is still available but not recommended due to the synchronization issues described above.