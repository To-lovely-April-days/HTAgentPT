#!/usr/bin/env bash
# 把对话模型从 Qwen3.8-27B 换成 Muse Glimmer 1.5 30B（Meta，2026-12-18 发布，Apache 2.0），以及一条命令换回去。
#
#   sudo bash deploy/model-switch/glimmer.sh check    只看，不动：显卡和驱动、磁盘、现在跑的是哪个模型
#   sudo bash deploy/model-switch/glimmer.sh fetch    下载新模型和它的运行环境（约 25 GB，不影响现在的模型，随时可以做）
#   sudo bash deploy/model-switch/glimmer.sh start    切过去：停掉现在的模型，起新的。起不来会自己换回去
#   sudo bash deploy/model-switch/glimmer.sh back     换回 Qwen3.8-27B
#   sudo bash deploy/model-switch/glimmer.sh status   现在跑的是哪个
#   sudo bash deploy/model-switch/glimmer.sh ctx max     把新模型的上下文开到最大：模型自己支持一百万，实际能开多大看显存放得下多少，
#                                                        由模型服务自己算（要重启新模型，几分钟内助手用不了；起不来会改回原来的数）
#   sudo bash deploy/model-switch/glimmer.sh ctx 65536   或者写明一个数
#
# 怎么做的：现在的模型（systemd 服务 htagent-chat，vLLM 0.30）原样留着不动。新模型要新版的 vLLM，
# 用 vLLM 官方给它出的容器镜像另起一个容器（htagent-chat-glimmer），占同一个地址 172.17.0.1:8000。
# 两个不能同时开（显卡放不下，地址也是同一个），所以切的那几分钟助手用不了，要挑没人用的时候做。
# 用的是 Meta 自己出的 4 位版（NVFP4，17 GB，Blackwell 显卡专用）：完整精度的那份 60 GB，这块 72 GB 的卡放不下。
#
# 切过去以后还要在后台「系统设置 → 对话模型」里选「Muse Glimmer 1.5 30B」并保存，程序才会按它的说法发请求；换回来同理选回 Qwen。
# 依据：https://recipes.vllm.ai/meta-models/Muse-Glimmer-1.5-30B 和模型说明里的 GETTING_STARTED.md。
set -euo pipefail

MODELS="${MODELS:-/srv/htagent/models}"
HF="${HF:-/srv/htagent/vllm/bin/hf}"
# 镜像默认走国内的转发；拉不动就在命令前面写 GLIMMER_IMAGE=vllm/vllm-openai:muse-glimmer-15 直接从官方拉
IMAGE="${GLIMMER_IMAGE:-docker.m.daocloud.io/vllm/vllm-openai:muse-glimmer-15}"
NAME=htagent-chat-glimmer
OLD=htagent-chat
REPO=meta-models/Muse-Glimmer-1.5-30B-NVFP4
DIR=Muse-Glimmer-1.5-30B-NVFP4
ADDR="${ADDR:-172.17.0.1}"
PORT=8000
UTIL_GIVEN="${UTIL:+1}"       # 命令前面有没有写明 UTIL（ctx 用：没写明就沿用正在跑的那个数）
# 给它用多少显存。0.65 × 72 GB ≈ 47 GB：权重 17 GB + 加速用的小模型 2 GB，剩下的放上下文。
# 2026-12-30 在服务器上试成的数（Qwen 原来用 0.68，文档解析、向量这些那时都放得下）；第一次切过去时用的是 0.45
UTIL="${UTIL:-0.65}"
# 上下文长度。auto = 交给模型服务自己定：取「模型支持的最大」和「显存放得下的最大」里小的那个。
# 2026-12-30 在服务器上 0.65 的显存下开到了模型的最大值 1048576，显存里一共放得下 1657970 个 token。
# 第一次切过去时照 Qwen 开的 32768：这个模型最高档一次能想掉六七千个 token（想的也算在回答长度里），查过几轮资料就不够写了
CTX="${CTX:-auto}"
SEQS="${SEQS:-8}"             # 同时回答几个人，和原来一样

say() { printf '%s\n' "$*"; }
die() { printf '出错：%s\n' "$*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "要用 sudo 运行"

served_ctx() { curl -sf -m 5 "http://$ADDR:$PORT/v1/models" 2>/dev/null | grep -o '"max_model_len":[0-9]*' | head -1 | cut -d: -f2; }
healthy() { curl -sf -m 5 "http://$ADDR:$PORT/v1/models" >/dev/null 2>&1; }
served() { curl -sf -m 5 "http://$ADDR:$PORT/v1/models" 2>/dev/null | grep -o '"id":"[^"]*"' | head -1 | cut -d'"' -f4; }

wait_up() {   # 等模型服务起来，最多等 $1 秒；每 15 秒说一声
  local limit="$1" t=0
  while [ "$t" -lt "$limit" ]; do
    healthy && return 0
    sleep 15; t=$((t + 15)); say "  还在加载…（$t 秒）"
    # 新模型的容器要是已经退了，就不用等了
    if [ "${2:-}" = container ] && [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" != true ]; then return 1; fi
  done
  return 1
}

current_arg() {   # 正在跑的新模型容器启动时某个参数的值，比如 current_arg --max-model-len
  docker inspect -f '{{range .Args}}{{println .}}{{end}}' "$NAME" 2>/dev/null | awk -v k="$1" '$0 == k { f = 1; next } f == 1 { print; f = 2 }'
}

room() {   # 显存里一共放得下多少上下文（vLLM 启动时自己算出来打在日志里的那几行）
  docker logs "$NAME" 2>&1 | grep -iE 'GPU KV cache size|Maximum concurrency' | tail -2 | sed 's/^/    /' || true
}

keep_up() {   # 起稳了：以后服务器重启、容器意外退出都自己起来
  docker update --restart unless-stopped "$NAME" >/dev/null || say "  注意：没设上自动重启，服务器重启后要再跑一次 start。"
}

status() {
  local st; st="$(docker inspect -f '{{.State.Status}}' "$NAME" 2>/dev/null | grep . || true)"
  say "老模型的服务（$OLD）：$(systemctl is-active "$OLD" 2>/dev/null || true)"
  say "新模型的容器（$NAME）：${st:-没有}"
  if [ -n "$st" ]; then say "新模型的上下文：$(served_ctx)（启动时写的是 $(current_arg --max-model-len)）"; room; fi
  if healthy; then say "现在答话的模型：$(served)"; else say "现在 $ADDR:$PORT 上没有模型在答话"; fi
  nvidia-smi --query-gpu=name,driver_version,memory.used,memory.total --format=csv,noheader 2>/dev/null | sed 's/^/显卡：/' || true
}

check() {
  say "== 显卡和驱动"
  nvidia-smi --query-gpu=name,driver_version,memory.used,memory.total --format=csv,noheader || die "nvidia-smi 跑不了"
  local drv; drv="$(nvidia-smi --query-gpu=driver_version --format=csv,noheader | head -1 | cut -d. -f1)"
  if [ "${drv:-0}" -lt 580 ]; then say "  注意：驱动是 $drv 版。新模型的镜像是照 580 版以上的驱动做的，低了可能起不来（起不来会自己换回去）。"; else say "  驱动 $drv 版，够。"; fi
  say "== 磁盘（$MODELS 所在的盘，要 25 GB 以上；镜像另外要 20 GB 左右）"
  df -h "$MODELS" | tail -1
  say "== 容器里能不能用显卡"
  if docker info 2>/dev/null | grep -qi nvidia; then say "  能（Docker 认得 nvidia）。"; else say "  没看到 nvidia 运行时：文档解析的容器在用显卡的话一般没问题，start 时见分晓。"; fi
  say "== 现在的情况"
  status
  say "== 下载好了没有"
  [ -f "$MODELS/$DIR/config.json" ] && say "  模型：有（$(du -sh "$MODELS/$DIR" | cut -f1)）" || say "  模型：还没有，先跑 fetch"
  [ -f "$MODELS/$DIR-assistant/config.json" ] && say "  加速用的小模型：有" || say "  加速用的小模型：还没有（没有也能跑，只是慢一些）"
  docker image inspect "$IMAGE" >/dev/null 2>&1 && say "  运行环境的镜像：有" || say "  运行环境的镜像：还没有，先跑 fetch"
}

fetch() {
  say "== 拉运行环境的镜像（约 20 GB）：$IMAGE"
  docker pull "$IMAGE" || die "镜像拉不下来。换官方地址再试：sudo GLIMMER_IMAGE=vllm/vllm-openai:muse-glimmer-15 bash $0 fetch"
  [ -x "$HF" ] || die "没找到下载工具 $HF（原来下 Qwen 用的那个）"
  say "== 下载模型（17 GB）到 $MODELS/$DIR"
  "$HF" download "$REPO" --local-dir "$MODELS/$DIR" || die "模型下不下来。走国内镜像再试：sudo HF_ENDPOINT=https://hf-mirror.com bash $0 fetch"
  say "== 下载加速用的小模型（2 GB）"
  "$HF" download "$REPO-assistant" --local-dir "$MODELS/$DIR-assistant" || say "  小模型没下下来：不影响用，只是出字慢一些。"
  say "下载好了。挑没人用的时候跑：sudo bash $0 start"
}

run_new() {   # $1：解析器的名字
  local spec=()
  [ -f "$MODELS/$DIR-assistant/config.json" ] && spec=(--speculative-config "{\"method\":\"dflash\",\"model\":\"/models/$DIR-assistant\",\"num_speculative_tokens\":15}")
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  # 先不设「退了自动重启」：参数不对时容器要老老实实退掉，上面的 wait_up 才看得出来、马上换下一种试；起稳了再在 start 里补上
  docker run -d --name "$NAME" --gpus all --ipc=host \
    -p "$ADDR:$PORT:8000" -v "$MODELS:/models:ro" \
    "$IMAGE" "/models/$DIR" \
    --served-model-name "$REPO" --host 0.0.0.0 --port 8000 \
    --generation-config auto --max-model-len "$CTX" --gpu-memory-utilization "$UTIL" --max-num-seqs "$SEQS" \
    --enable-prefix-caching --enable-auto-tool-choice \
    --tool-call-parser "$1" --reasoning-parser "$1" \
    --default-chat-template-kwargs '{"reasoning_effort":"low"}' \
    ${spec[@]+"${spec[@]}"} >/dev/null   # 这样写：没有小模型时 spec 是空的，老版本的 bash 直接写 "${spec[@]}" 会报错
}

back() {
  say "== 换回 Qwen3.8-27B"
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  systemctl enable "$OLD" >/dev/null 2>&1 || true
  systemctl start "$OLD" || die "老模型的服务起不来：sudo journalctl -u $OLD -n 40 --no-pager"
  if wait_up 600; then say "换回来了，现在答话的是：$(served)"; else die "老模型 10 分钟还没起来：sudo journalctl -u $OLD -n 40 --no-pager"; fi
  say "记得到后台「系统设置 → 对话模型」里选回「Qwen/Qwen3.8-27B」并保存。"
}

start() {
  [ -f "$MODELS/$DIR/config.json" ] || die "模型还没下载，先跑：sudo bash $0 fetch"
  docker image inspect "$IMAGE" >/dev/null 2>&1 || die "运行环境的镜像还没有，先跑：sudo bash $0 fetch"
  say "== 停掉现在的模型（这之后助手暂时用不了）"
  # 开机自启也先关掉：不然服务器重启以后老的、新的会抢同一个地址和显卡
  systemctl disable "$OLD" >/dev/null 2>&1 || true
  systemctl stop "$OLD" || true
  sleep 5
  local ok=0 parser
  # 解析器的名字官方配方写的是 muse_glimmer；vLLM 里有一个改动把 1.5 的叫 muse。先试配方上的，容器一起来就退了再试另一个
  for parser in muse_glimmer muse; do
    say "== 起新模型（解析器 $parser），加载要几分钟"
    run_new "$parser"
    if wait_up 720 container; then ok=1; break; fi
    say "  没起来，最后几行日志："
    docker logs --tail 25 "$NAME" 2>&1 | sed 's/^/    /' || true
  done
  if [ "$ok" != 1 ]; then
    say "新模型起不来，换回原来的。上面的日志发回来看是什么原因。"
    back
    exit 1
  fi
  keep_up
  say "起来了，现在答话的是：$(served)，上下文 $(served_ctx)"
  room
  say "== 问它一句中文试试"
  curl -s -m 120 "http://$ADDR:$PORT/v1/chat/completions" -H 'Content-Type: application/json' \
    -d "{\"model\":\"$REPO\",\"reasoning_effort\":\"low\",\"max_tokens\":1200,\"messages\":[{\"role\":\"user\",\"content\":\"用两句话说说高压加氢反应釜选材质要注意什么。\"}]}" \
    | python3 -c "import sys,json; d=json.load(sys.stdin); m=d['choices'][0]['message']; print('  回答：', (m.get('content') or '').strip()[:400]); print('  用了', d.get('usage',{}).get('completion_tokens'), '个字（含它想的）')" \
    || say "  这一句没问成，看日志：sudo docker logs --tail 40 $NAME"
  say ""
  say "下一步：到后台「系统设置 → 对话模型」里选「Muse Glimmer 1.5 30B」并保存（地址不用改）。"
  say "不满意随时换回去：sudo bash $0 back"
}

resize() {   # 只改新模型的上下文：照原来的参数重起一遍，起不来就改回原来的数（不会换回 Qwen）
  local new="${1:-}" old parser
  # max：交给模型服务自己定（vLLM 的 --max-model-len auto：取「模型支持的最大」和「显存放得下的最大」里小的那个）
  [ "$new" = max ] && new=auto
  [ "$new" = auto ] || { [[ "$new" =~ ^[0-9]+$ ]] && [ "$new" -ge 8192 ]; } || die "要写上下文的大小：sudo bash $0 ctx max（开到最大），或者 sudo bash $0 ctx 65536"
  [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" = true ] || die "新模型没在跑。先跑：sudo bash $0 start"
  old="$(current_arg --max-model-len || true)"; parser="$(current_arg --tool-call-parser || true)"
  [ -n "$old" ] && [ -n "$parser" ] || die "没读出现在的启动参数，没动。"
  [ -n "$UTIL_GIVEN" ] || UTIL="$(current_arg --gpu-memory-utilization || true)"
  [ -n "$UTIL" ] || UTIL=0.65
  [ "$old" != "$new" ] || [ -n "$UTIL_GIVEN" ] || { say "上下文已经是 $(served_ctx) 了（启动时写的是 $new），没动。"; room; return 0; }
  say "== 上下文从 $old 改成 $([ "$new" = auto ] && echo 最大 || echo "$new")（显存用量 $UTIL）。新模型要重启，加载要几分钟，这期间助手用不了"
  CTX="$new"; run_new "$parser"
  if wait_up 720 container; then
    keep_up
    say "改好了，现在答话的是：$(served)，上下文 $(served_ctx)"
    room
    say "后台不用改：系统会自己读到新的上下文（最多等 5 分钟）。"
    return 0
  fi
  say "  没起来，最后几行日志（放不下的话里面会写显存最多放得下多少）："
  docker logs --tail 25 "$NAME" 2>&1 | sed 's/^/    /' || true
  say "== 改回原来的 $old"
  CTX="$old"; run_new "$parser"
  if wait_up 720 container; then keep_up; say "已经改回原来的（现在上下文 $(served_ctx)），助手可以照常用。把上面的日志发回来看是什么原因。"; exit 1; fi
  die "改回去也没起来。先换回 Qwen：sudo bash $0 back（换回后到后台选回 Qwen）"
}

case "${1:-}" in
  check) check ;;
  fetch) fetch ;;
  start) start ;;
  back) back ;;
  status) status ;;
  ctx) resize "${2:-}" ;;
  *) sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
