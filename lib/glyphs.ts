import chalk from 'chalk';

export default class Glyph {
  static Bullet = chalk.bold('\u25cf');
  static Arrow  = chalk.bold('\u27a4');
  static Good   = chalk.bold.green('\u2714');
  static Fail   = chalk.bold.red('\u2717');
}