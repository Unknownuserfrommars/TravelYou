# Third-party notices

## @variflight-ai/variflight-mcp

The request contract used in `src/lib/providers/flight/variflight.ts`
(`POST https://mcp.variflight.com/api/v1/mcp/data`, the `X-VARIFLIGHT-KEY`
header, and the `getFlightPriceByCities` endpoint shape) follows the official
[@variflight-ai/variflight-mcp](https://www.npmjs.com/package/@variflight-ai/variflight-mcp)
server by Variflight (https://mcp.variflight.com).

Flight schedules, fares and seat availability are served by Variflight and
remain subject to their terms. Licensed ISC.

## Joooook/12306-mcp

The station-directory, ticket-query, seat-fare, and availability normalization
in `src/lib/providers/train/12306.ts` is adapted from
[Joooook/12306-mcp](https://github.com/Joooook/12306-mcp).

MIT License

Copyright (c) 2025 Jok

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Administrative-division snapshots

The 2025 mainland code list in `src/data/china-admin-divisions-2025.ts` is
generated from the National Place Name Database snapshot mirrored by
[yescallop/areacodes](https://github.com/yescallop/areacodes), commit
`e2c2b2e1fb4ce1fb76e879aa0b80e229adaf950c`. That dataset is offered under
CC0 1.0.

The Hong Kong, Macao and Taiwan name transcription seed is adapted from
[modood/Administrative-divisions-of-China](https://github.com/modood/Administrative-divisions-of-China),
commit `c49d495b40ac73eb1a66f6eeae5f8fd10696f035`, and cross-checked against the
government sources recorded in the generated file. The source project is MIT
licensed; the MIT terms reproduced above apply.
