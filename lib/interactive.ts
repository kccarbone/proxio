import { stdin, stdout, exit } from 'node:process';

// Escape sequences
const ESC = '\u001B[';
const HIDE_CURSOR = `${ESC}?25l`;
const SHOW_CURSOR = `${ESC}?25h`;

// Special keys
const MOD_SHIFT = [49,59,50];
const KEY_INTERRUPT = [[3]];
const KEY_ENTER = [[13]];
const KEY_SPACEBAR = [[32]];
const KEY_UP =    [[27,91,65],[27,79,65]];
const KEY_DOWN =  [[27,91,66],[27,79,66]];
const KEY_RIGHT = [[27,91,67],[27,79,67],[27,91,...MOD_SHIFT,67]];
const KEY_LEFT =  [[27,91,68],[27,79,68],[27,91,...MOD_SHIFT,68]];
const KEY_OPT_RIGHT = [[27,102]];
const KEY_OPT_LEFT =  [[27,98]];

// Helper functions
function keyMatch(input: number[], keyTemplate: number[][]) {
  return keyTemplate.some(x => (x.length === input.length) &&
    x.every((y, i) => y === input[i]));
}

function shiftFlag(data: number[]) {
  return (data.length >= 5) && keyMatch(data.slice(2, 5), [MOD_SHIFT]);
}

// Types
interface KeypressCallback {
  condition: (data: number[]) => boolean,
  callback: Function
}

// Main module
class InteractiveSession {
  private _resolveWait?: Function = undefined;
  private _callbacks: KeypressCallback[] = [];
  private _debug?: (data: number[]) => void;
  private readonly _dataHandler = this.dataReceived.bind(this);
  
  private dataReceived(data: Buffer) {
    const bytes = [...data];

    if (this._debug) {
      this._debug(bytes);
    }

    for (let i = 0; i < this._callbacks.length; i++) {
      const cb: KeypressCallback = this._callbacks[i];

      if (cb.condition(bytes)) {
        cb.callback(shiftFlag(bytes));
      }
    }

    if (keyMatch(bytes, KEY_INTERRUPT)) {
      process.exit();
    }
  }

  /** Common usage: session.debug(bytes => console.log(bytes)); */
  debug(callback: (data: number[]) => void) {
    this._debug = callback;
  }

  on(condition: (data: number[]) => boolean, callback: Function) {
    this._callbacks.push({ condition, callback });
  }

  onChar(charStr: string, callback: Function) {
    if (charStr.length !== 1) {
      throw new Error('Input must be a single character');
    }
    const charCode = charStr.charCodeAt(0);
    const matchCodes = [[charCode]];

    if (charCode < 33 || charCode > 126) {
      throw new Error('Invalid character');
    }
    if (charCode >= 65 && charCode <= 90) {
      matchCodes.push([charCode + 32]); // also include lowercase
    }
    if (charCode >= 97 && charCode <= 122) {
      matchCodes.push([charCode - 32]); // also include uppercase
    }

    this.on(x => keyMatch(x, matchCodes), callback);
  }

  onEnterKey(callback: Function) {
    this.on(x => keyMatch(x, KEY_ENTER), callback);
  }

  onSpacebar(callback: Function) {
    this.on(x => keyMatch(x, KEY_SPACEBAR), callback);
  }

  onArrowUp(callback: Function) {
    this.on(x => keyMatch(x, KEY_UP), callback);
  }

  onArrowDown(callback: Function) {
    this.on(x => keyMatch(x, KEY_DOWN), callback);
  }

  onArrowRight(callback: Function) {
    this.on(x => keyMatch(x, KEY_RIGHT), callback);
  }

  onArrowLeft(callback: Function) {
    this.on(x => keyMatch(x, KEY_LEFT), callback);
  }

  onArrowRightOpt(callback: Function) {
    this.on(x => keyMatch(x, KEY_OPT_RIGHT), callback);
  }

  onArrowLeftOpt(callback: Function) {
    this.on(x => keyMatch(x, KEY_OPT_LEFT), callback);
  }

  onInterrupt(callback: Function) {
    this.on(x => keyMatch(x, KEY_INTERRUPT), callback);
  }

  writeLine(msg: string) {
    stdout.write(msg);
    stdout.write('\n');
  }

  overwriteLine(msg: string, lines = 1) {
    stdout.moveCursor(0, (lines * -1));
    stdout.clearLine(0);
    stdout.write(msg);
    stdout.write('\n');
  }

  hideCursor() {
    stdout.write(HIDE_CURSOR);
  }

  showCursor() {
    stdout.write(SHOW_CURSOR);
  }

  async begin() {
    stdin.on('data', this._dataHandler);
    stdin.setRawMode(true);
    stdin.resume();
    this.hideCursor();
    
    return new Promise(r => {
      this._resolveWait = r;
    });
  }

  end() {
    stdin.off('data', this._dataHandler);
    stdin.setRawMode(false);
    stdin.pause();
    this.showCursor();
    this._resolveWait?.();
  }
}

export default InteractiveSession;