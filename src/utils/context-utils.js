import { existsSync } from 'fs';
import { join } from 'path';
import { readFileSync } from 'fs';

/**
 * Get project information from the current directory
 * @returns {Object} Project info with projectId and isProject flag
 */
export async function getProjectInfo() {
  // Check if we're in a taskwerk project
  const taskwerkDir = join(process.cwd(), '.taskwerk');
  const isProject = existsSync(taskwerkDir);

  if (!isProject) {
    return {
      isProject: false,
      projectId: 'GLOBAL',
      projectPath: null,
    };
  }

  // Try to get project name from package.json or directory name
  let projectName = null;

  const packageJsonPath = join(process.cwd(), 'package.json');
  if (existsSync(packageJsonPath)) {
    try {
      const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
      projectName = packageJson.name;
    } catch (error) {
      // Ignore parse errors
    }
  }

  // Fall back to directory name
  if (!projectName) {
    projectName = process.cwd().split('/').pop();
  }

  return {
    isProject: true,
    projectId: projectName,
    projectPath: process.cwd(),
  };
}
