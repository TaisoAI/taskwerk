#!/usr/bin/env node

import { execSync } from 'child_process';
import chalk from 'chalk';
import inquirer from 'inquirer';

console.log(chalk.bold.blue(`\n🧪 Taskwerk CI Validation\n`));

async function run() {
  try {
    // Step 1: Check git status
    console.log(chalk.blue('📋 Step 1: Checking git status...'));
    const hasChanges = execSync('git status --porcelain').toString().trim();
    
    if (hasChanges) {
      console.log(chalk.yellow('\n⚠️  You have uncommitted changes:'));
      execSync('git status --short', { stdio: 'inherit' });
      
      const { proceed } = await inquirer.prompt([{
        type: 'confirm',
        name: 'proceed',
        message: 'Continue with uncommitted changes?',
        default: false
      }]);
      
      if (!proceed) {
        console.log(chalk.red('❌ CI validation cancelled.'));
        process.exit(1);
      }
    }

    // Step 2: Run build
    console.log(chalk.blue('\n🔨 Step 2: Running build...'));
    try {
      execSync('npm run build', { stdio: 'inherit' });
      console.log(chalk.green('✅ Build completed successfully'));
    } catch (error) {
      console.log(chalk.red('❌ Build failed'));
      process.exit(1);
    }

    // Step 3: Run tests
    console.log(chalk.blue('\n🧪 Step 3: Running tests...'));
    try {
      execSync('npm test', { stdio: 'inherit' });
      console.log(chalk.green('✅ All tests passed'));
    } catch (error) {
      console.log(chalk.red('❌ Tests failed'));
      process.exit(1);
    }

    // Step 4: Push to CI (if on branch)
    const branch = execSync('git rev-parse --abbrev-ref HEAD').toString().trim();
    
    if (branch !== 'main') {
      console.log(chalk.yellow(`\n⚠️  You're on branch '${branch}', not 'main'.`));
      console.log(chalk.gray('Skipping CI push for non-main branch.'));
    } else {
      console.log(chalk.blue('\n🚀 Step 4: Pushing to trigger CI...'));
      
      const { pushToCI } = await inquirer.prompt([{
        type: 'confirm',
        name: 'pushToCI',
        message: 'Push to main to trigger CI?',
        default: true
      }]);
      
      if (pushToCI) {
        try {
          execSync('git push origin main');
          console.log(chalk.green('✅ Pushed to main'));
          
          // Get the pushed commit SHA
          const pushedCommitSha = execSync('git rev-parse HEAD').toString().trim();
          console.log(chalk.gray(`\nMonitor CI at: https://github.com/taisoai/taskwerk/actions`));
          console.log(chalk.gray(`Commit: ${pushedCommitSha.substring(0, 7)}`));
          
          console.log(chalk.green('\n✅ CI validation initiated!'));
          console.log(chalk.gray('Run "npm run publish-release" when CI passes to complete the release.'));
        } catch (error) {
          console.log(chalk.red('❌ Failed to push to main'));
          process.exit(1);
        }
      }
    }

    console.log(chalk.bold.green('\n✅ Local validation complete!\n'));
    
  } catch (error) {
    console.error(chalk.red('\n❌ CI validation failed:'), error.message);
    process.exit(1);
  }
}

run();