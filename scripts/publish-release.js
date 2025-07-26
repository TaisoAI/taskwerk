#!/usr/bin/env node

import { execSync, spawnSync } from 'child_process';
import { readFileSync } from 'fs';
import { join } from 'path';
import chalk from 'chalk';
import inquirer from 'inquirer';

console.log(chalk.bold.blue(`\n📦 Taskwerk Release Publisher\n`));

// Helper to check if GitHub release exists
function checkGitHubRelease(version) {
  try {
    const ghCheck = spawnSync('gh', ['--version'], { stdio: 'pipe' });
    if (ghCheck.status !== 0) {
      return false;
    }
    
    const result = spawnSync('gh', ['release', 'view', `v${version}`], { 
      encoding: 'utf8',
      stdio: 'pipe' 
    });
    return result.status === 0;
  } catch {
    return false;
  }
}

// Helper to check if npm version exists
function checkNpmVersion(packageName, version) {
  try {
    const result = spawnSync('npm', ['view', `${packageName}@${version}`, 'version'], {
      encoding: 'utf8',
      stdio: 'pipe'
    });
    return result.stdout.trim() === version;
  } catch {
    return false;
  }
}

// Helper to check CI status
async function checkCIStatus() {
  console.log(chalk.gray('Checking CI status...'));
  
  try {
    const result = spawnSync('gh', [
      'run', 'list', 
      '--branch', 'main',
      '--workflow', 'ci.yml',
      '--limit', '1',
      '--json', 'status,conclusion,headSha'
    ], {
      encoding: 'utf8',
      stdio: 'pipe'
    });
    
    if (result.status === 0 && result.stdout) {
      const runs = JSON.parse(result.stdout);
      if (runs.length > 0) {
        const latestRun = runs[0];
        const currentSha = execSync('git rev-parse HEAD').toString().trim();
        
        if (latestRun.headSha !== currentSha) {
          console.log(chalk.yellow('⚠️  Latest CI run is not for current commit'));
          return 'outdated';
        }
        
        if (latestRun.status === 'completed') {
          return latestRun.conclusion === 'success' ? 'passed' : 'failed';
        } else {
          return 'running';
        }
      }
    }
  } catch {
    // Ignore errors
  }
  
  return 'unknown';
}

async function run() {
  try {
    // Check if we're on main branch
    const branch = execSync('git rev-parse --abbrev-ref HEAD').toString().trim();
    if (branch !== 'main') {
      console.log(chalk.red(`❌ You must be on the main branch to publish a release.`));
      console.log(chalk.yellow(`   Current branch: ${branch}`));
      process.exit(1);
    }

    // Read current version
    const packageJsonPath = join(process.cwd(), 'package.json');
    const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
    const version = packageJson.version;
    const tagName = `v${version}`;

    console.log(chalk.blue(`📌 Current version: ${version}\n`));

    // Check CI status
    const ciStatus = await checkCIStatus();
    
    if (ciStatus === 'failed') {
      console.log(chalk.red('❌ Latest CI run failed!'));
      console.log(chalk.yellow('Fix CI issues before publishing.'));
      process.exit(1);
    } else if (ciStatus === 'running') {
      console.log(chalk.yellow('⚠️  CI is still running'));
      const { waitForCI } = await inquirer.prompt([{
        type: 'confirm',
        name: 'waitForCI',
        message: 'Wait for CI to complete?',
        default: true
      }]);
      
      if (!waitForCI) {
        console.log(chalk.red('❌ Release cancelled.'));
        process.exit(0);
      }
      
      // TODO: Implement waiting logic
      console.log(chalk.yellow('Please run this command again when CI completes.'));
      process.exit(0);
    } else if (ciStatus === 'outdated') {
      console.log(chalk.yellow('⚠️  CI hasn\'t run for the current commit'));
      console.log(chalk.gray('Run "npm run run-ci" first to validate your changes.'));
      process.exit(1);
    } else if (ciStatus === 'passed') {
      console.log(chalk.green('✅ CI passed for current commit'));
    }

    // Check if release already exists
    console.log(chalk.gray('\nChecking existing releases...'));
    const hasGitHubRelease = checkGitHubRelease(version);
    const hasNpmRelease = checkNpmVersion('taskwerk', version);
    
    if (hasGitHubRelease && hasNpmRelease) {
      console.log(chalk.green(`✅ Version ${version} is already fully released!`));
      console.log(chalk.gray(`   GitHub: https://github.com/taisoai/taskwerk/releases/tag/${tagName}`));
      console.log(chalk.gray(`   npm: https://www.npmjs.com/package/taskwerk/v/${version}`));
      process.exit(0);
    }

    if (hasGitHubRelease || hasNpmRelease) {
      console.log(chalk.yellow('\n⚠️  Partial release detected:'));
      if (hasGitHubRelease) console.log(chalk.yellow(`   ✓ GitHub release exists`));
      if (hasNpmRelease) console.log(chalk.yellow(`   ✓ npm package exists`));
      
      const { continuePartial } = await inquirer.prompt([{
        type: 'confirm',
        name: 'continuePartial',
        message: 'Continue with partial release?',
        default: true
      }]);
      
      if (!continuePartial) {
        console.log(chalk.red('❌ Release cancelled.'));
        process.exit(0);
      }
    }

    // Get release notes
    console.log(chalk.blue('\n📝 Generate release notes:\n'));
    
    const lastTag = execSync('git describe --tags --abbrev=0 HEAD^ 2>/dev/null || echo ""').toString().trim();
    let commitMessages = '';
    
    if (lastTag) {
      commitMessages = execSync(`git log ${lastTag}..HEAD --pretty=format:"- %s (%h)" --no-merges`).toString();
    } else {
      commitMessages = execSync('git log --pretty=format:"- %s (%h)" --no-merges').toString();
    }

    console.log(chalk.gray('Recent commits:'));
    console.log(chalk.gray(commitMessages));

    const { releaseNotes } = await inquirer.prompt([{
      type: 'editor',
      name: 'releaseNotes',
      message: 'Edit release notes:',
      default: `# taskwerk ${version}\n\n## Changes\n\n${commitMessages}\n`
    }]);

    // Confirm release
    console.log(chalk.blue('\n📦 Release Summary:\n'));
    console.log(`Version: ${chalk.green(version)}`);
    console.log(`Tag: ${chalk.cyan(tagName)}`);
    console.log('\nRelease notes preview:');
    console.log(chalk.gray(releaseNotes.split('\n').slice(0, 10).join('\n')));
    if (releaseNotes.split('\n').length > 10) {
      console.log(chalk.gray('...'));
    }

    const { confirmRelease } = await inquirer.prompt([{
      type: 'confirm',
      name: 'confirmRelease',
      message: `Publish release ${version}?`,
      default: true
    }]);

    if (!confirmRelease) {
      console.log(chalk.red('❌ Release cancelled.'));
      process.exit(0);
    }

    // Create and push tag
    const tagExists = spawnSync('git', ['rev-parse', tagName], { stdio: 'pipe' }).status === 0;
    
    if (!tagExists) {
      console.log(chalk.blue('\n🏷️  Creating release tag...'));
      const tagMessage = `Release ${tagName}\n\n${releaseNotes}`;
      execSync(`git tag -a ${tagName} -m "${tagMessage.replace(/"/g, '\\"')}"`);
      console.log(chalk.green(`✅ Created tag ${tagName}`));
    }

    // Push tag (this triggers release workflow)
    console.log(chalk.blue('\n🚀 Pushing tag to trigger release...'));
    execSync(`git push origin ${tagName}`);
    console.log(chalk.green('✅ Pushed tag (release workflow triggered)'));

    console.log(chalk.blue('\n📦 Release workflow started...'));
    console.log(chalk.gray('The workflow will:'));
    console.log(chalk.gray('  1. Create GitHub release'));
    console.log(chalk.gray('  2. Publish to npm'));
    console.log(chalk.gray('\nMonitor progress at:'));
    console.log(chalk.cyan(`https://github.com/taisoai/taskwerk/actions`));

    console.log(chalk.bold.green(`\n🎉 Release ${version} initiated!\n`));

  } catch (error) {
    console.error(chalk.red('\n❌ Release failed:'), error.message);
    process.exit(1);
  }
}

run();