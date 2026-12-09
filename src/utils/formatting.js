import chalk from 'chalk';

/**
 * Format a task for display
 * @param {Object} task - The task object
 * @returns {string} Formatted task string
 */
export function formatTask(task) {
  const lines = [];

  lines.push(chalk.bold('\nTask Details:'));
  lines.push(`  ID: ${chalk.cyan(task.id)}`);
  lines.push(`  Name: ${chalk.cyan(task.name)}`);

  if (task.description) {
    lines.push(`  Description: ${task.description}`);
  }

  lines.push(`  Status: ${formatStatus(task.status)}`);

  if (task.priority) {
    lines.push(`  Priority: ${formatPriority(task.priority)}`);
  }

  if (task.assignee) {
    lines.push(`  Assignee: ${chalk.cyan(task.assignee)}`);
  }

  if (task.tags && task.tags.length > 0) {
    lines.push(`  Tags: ${task.tags.map(t => chalk.blue(`#${t}`)).join(' ')}`);
  }

  if (task.estimate) {
    lines.push(`  Estimate: ${chalk.yellow(task.estimate)}`);
  }

  if (task.parent_id) {
    lines.push(`  Parent: ${chalk.gray(task.parent_id)}`);
  }

  lines.push(`  Created: ${new Date(task.created_at).toLocaleString()}`);

  if (task.updated_at !== task.created_at) {
    lines.push(`  Updated: ${new Date(task.updated_at).toLocaleString()}`);
  }

  lines.push('');

  return lines.join('\n');
}

function formatStatus(status) {
  const statusColors = {
    'todo': chalk.gray,
    'in-progress': chalk.yellow,
    'done': chalk.green,
    'blocked': chalk.red,
    'review': chalk.cyan,
    'cancelled': chalk.strikethrough,
  };

  const color = statusColors[status] || chalk.white;
  return color(status);
}

function formatPriority(priority) {
  const priorityColors = {
    critical: chalk.red,
    high: chalk.yellow,
    medium: chalk.blue,
    low: chalk.gray,
  };

  const color = priorityColors[priority] || chalk.white;
  return color(priority);
}
