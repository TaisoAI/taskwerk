# Contributing to Taskwerk

We love your input! We want to make contributing to Taskwerk as easy and transparent as possible.

## Code Style

We use Prettier and ESLint to maintain consistent code style. Before committing:

```bash
# Check formatting and linting
npm run check

# Auto-fix issues
npm run check:fix
```

### Optional: Install Pre-commit Hook

To automatically format code before each commit:

```bash
ln -s ../../scripts/pre-commit.sh .git/hooks/pre-commit
```

This ensures your code is always properly formatted before it reaches CI.

## Development Process

1. Fork the repo and create your branch from `main`
2. Run `npm install` to set up dependencies
3. Make your changes
4. Run `npm test` to ensure tests pass
5. Run `npm run check:fix` to format and lint
6. Commit your changes
7. Push and create a Pull Request

## Pull Request Process

1. Ensure all tests pass (`npm test`)
2. Update documentation if needed
3. The PR will trigger CI checks for:
   - Linting
   - Code formatting
   - Tests on Node 18, 20, and 22
   - Build verification

## Testing

```bash
# Run all tests
npm test

# Run tests with coverage
npm run test:coverage

# Run specific test file
npx vitest run test/commands/task/list.test.js

# Run tests in watch mode
npm run test:watch
```

## Release Process (Maintainers)

We use a two-phase release process to ensure reliability:

### Phase 1: Pre-release Validation

```bash
# Ensure you're on main with latest changes
git checkout main
git pull origin main

# Update version if needed
npm version patch  # or minor/major

# Validate with CI
npm run run-ci
```

This will:
- Run local build and tests
- Push to main to trigger CI
- Show you the CI status

### Phase 2: Publish Release

After CI passes:

```bash
npm run publish-release
```

This will:
- Verify CI has passed
- Prompt for release notes
- Create and push release tag
- Trigger automated GitHub release and npm publish

See [docs/release-process.md](docs/release-process.md) for detailed information about the release workflow and troubleshooting.

## License

By contributing, you agree that your contributions will be licensed under the MIT License.