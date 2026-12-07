export interface NeedsYouDetailHandle {
  readonly armChoice: (index: number) => boolean;
  readonly confirmArmed: () => boolean;
  readonly cancelArmed: () => boolean;
  readonly focusTextInput: () => boolean;
  readonly submitFromTextInput: () => boolean;
  readonly stepQuestion?: (delta: -1 | 1) => boolean;
  readonly hasTextInput: boolean;
  readonly canDecide: boolean;
}
