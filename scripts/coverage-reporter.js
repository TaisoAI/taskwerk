#!/usr/bin/env node

/**
 * Coverage Reporter Script
 * Extracts and displays the total coverage percentage from vitest coverage output
 */

import { spawn } from 'child_process';

// ANSI color codes
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const RED = '\x1b[31m';
const BOLD = '\x1b[1m';
const RESET = '\x1b[0m';

// Run the raw coverage command
const coverage = spawn('npm', ['run', 'test:coverage:raw'], {
  stdio: ['inherit', 'pipe', 'pipe'],
  shell: true
});

let output = '';
let errorOutput = '';

// Capture stdout
coverage.stdout.on('data', (data) => {
  const text = data.toString();
  output += text;
  process.stdout.write(data);
});

// Capture stderr
coverage.stderr.on('data', (data) => {
  const text = data.toString();
  errorOutput += text;
  process.stderr.write(data);
});

// Process the output when done
coverage.on('close', (code) => {
  // Look for the "All files" line in the coverage output
  const allFilesMatch = output.match(/All files\s+\|\s+([\d.]+)\s+\|\s+([\d.]+)\s+\|\s+([\d.]+)\s+\|\s+([\d.]+)/);
  
  if (allFilesMatch) {
    const [, statements, branches, functions, lines] = allFilesMatch;
    const avgCoverage = (
      parseFloat(statements) + 
      parseFloat(branches) + 
      parseFloat(functions) + 
      parseFloat(lines)
    ) / 4;
    
    // Determine color based on coverage
    let color = RED;
    if (avgCoverage >= 80) color = GREEN;
    else if (avgCoverage >= 60) color = YELLOW;
    
    // Print summary
    console.log('\n' + '='.repeat(60));
    console.log(`${BOLD}📊 COVERAGE SUMMARY${RESET}`);
    console.log('='.repeat(60));
    console.log(`Statements : ${formatPercent(statements)}`);
    console.log(`Branches   : ${formatPercent(branches)}`);
    console.log(`Functions  : ${formatPercent(functions)}`);
    console.log(`Lines      : ${formatPercent(lines)}`);
    console.log('-'.repeat(60));
    console.log(`${BOLD}Total Coverage: ${color}${avgCoverage.toFixed(2)}%${RESET}`);
    console.log('='.repeat(60) + '\n');
  } else {
    console.log('\n⚠️  Could not parse coverage data from output');
  }
  
  // Exit with the same code as the test command
  process.exit(code);
});

function formatPercent(value) {
  const num = parseFloat(value);
  let color = RED;
  if (num >= 80) color = GREEN;
  else if (num >= 60) color = YELLOW;
  
  return `${color}${num.toFixed(2)}%${RESET}`;
}