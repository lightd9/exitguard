// Adapted from Ellipsis-Labs/rise-public SDK 0.13.0 accounts/internal.ts. MIT; see LICENSE.
import {
  createDecoder, getI64Decoder, getI8Decoder, getStructDecoder,
  getU32Decoder, getU8Decoder, transformDecoder, type Decoder,
} from '@solana/kit';
import type { TraderState, TraderPosition } from '@ellipsis-labs/rise';

const getSignedI56Decoder = () => createDecoder({
  fixedSize: 7,
  read(bytes, offset) {
    let value = 0n;
    for (let i = 0; i < 7; i++) value |= BigInt(bytes[offset + i] ?? 0) << (8n * BigInt(i));
    if ((bytes[offset + 6] ?? 0) & 0x80) value |= -1n << 56n;
    return [value, offset + 7];
  },
});

export const getTraderStateDecoder = (): Decoder<TraderState> => transformDecoder(
  getStructDecoder([
    ['quoteLotCollateral', getI64Decoder()], ['flags', getU32Decoder()], ['_padding', getU8Decoder()],
    ['globalPositionSequenceNumber', getU8Decoder()], ['makerFeeOverrideMultiplier', getI8Decoder()],
    ['takerFeeOverrideMultiplier', getI8Decoder()],
  ]),
  ({ _padding, ...state }) => state as TraderState,
);

export const getTraderPositionDecoder = (): Decoder<TraderPosition> => getStructDecoder([
  ['baseLotPosition', getI64Decoder()], ['virtualQuoteLotPosition', getI64Decoder()],
  ['cumulativeFundingSnapshot', getI64Decoder()], ['positionSequenceNumber', getU8Decoder()],
  ['accumulatedFundingForActivePosition', getSignedI56Decoder()],
]) as Decoder<TraderPosition>;
