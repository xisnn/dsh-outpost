export interface DialogButton {
  text: string;
  style?: 'cancel' | 'default' | 'destructive';
  onPress?: () => void;
}

export interface DialogRequest {
  title: string;
  message: string;
  buttons: readonly DialogButton[];
}

export type ShowDialog = (title: string, message: string, buttons?: DialogButton[]) => void;
export type DialogState = { request: DialogRequest; closing: boolean } | null;

/** The request identity also guards against a late tap or animation completion. */
export class DialogQueue {
  private pending: DialogRequest[] = [];
  private state: DialogState = null;

  constructor(private publish: (state: DialogState) => void) {}

  show: ShowDialog = (title, message, buttons) => {
    this.pending.push({ title, message, buttons: buttons?.length ? buttons : [{ text: '好' }] });
    if (!this.state) this.advance();
  };

  choose(request: DialogRequest, button = request.buttons.find(item => item.style === 'cancel')) {
    if (this.state?.request !== request || this.state.closing) return;
    this.state = { request, closing: true };
    this.publish(this.state);
    button?.onPress?.();
  }

  exited(request: DialogRequest) {
    if (this.state?.request === request && this.state.closing) this.advance();
  }

  private advance() {
    const request = this.pending.shift();
    this.state = request ? { request, closing: false } : null;
    this.publish(this.state);
  }
}
