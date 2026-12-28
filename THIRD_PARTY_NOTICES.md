# Third-party software in TorikBot

TorikBot is licensed under the GNU General Public License, version 3 (see LICENSE). It uses the
packages below, each under its own license.

Minecraft's item and block pictures belong to Mojang and are not part of TorikBot. TorikBot downloads
them from Mojang's own servers the first time it runs. TorikBot is not an official Minecraft product
and is not approved by or associated with Mojang or Microsoft.

## mineflayer-pathfinder, mineflayer, prismarine-chunk and minecraft-protocol

Some files in `core/src` contain modified copies of small parts of these packages:

- mineflayer-pathfinder, Copyright (c) 2020 Karang: the search loop in `bot/path-budget.js` and
  parts of `bot/route-resets.js`
- mineflayer, Copyright (c) 2015 Andrew Kelley: parts of `bot/fast-blocks.js`,
  `bot/entity-sweep.js`, `bot/lazy-tablist.js` and `shared/enchants.js`
- prismarine-chunk, Copyright (c) 2021 PrismarineJS: part of `bot/fluid-memo.js`
- minecraft-protocol, Copyright (c) 2020, PrismarineJS: part of `bot/fast-splitter.js`

mineflayer-pathfinder, mineflayer and prismarine-chunk are under the MIT License below.
minecraft-protocol is under the license printed after it.

MIT License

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

### minecraft-protocol

BSD 3-Clause License

Copyright (c) 2020, PrismarineJS
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its
   contributors may be used to endorse or promote products derived from
   this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
