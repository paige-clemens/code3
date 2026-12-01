# ---- Build whisper.cpp server ----
FROM node:24-bookworm AS whisper-build
RUN apt-get update && apt-get install -y --no-install-recommends \
      git cmake build-essential ca-certificates \
    && rm -rf /var/lib/apt/lists/*
ARG WHISPER_CPP_REF=master
RUN git clone --depth 1 --branch ${WHISPER_CPP_REF} \
      https://github.com/ggml-org/whisper.cpp /whisper.cpp
RUN cmake -S /whisper.cpp -B /whisper.cpp/build -DCMAKE_BUILD_TYPE=Release \
      -DBUILD_SHARED_LIBS=OFF \
    && cmake --build /whisper.cpp/build -j --target whisper-server

# ---- Runtime ----
FROM node:24-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg libgomp1 ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY --from=whisper-build /whisper.cpp/build/bin/whisper-server /usr/local/bin/whisper-server

WORKDIR /app
COPY package.json ./
COPY src/ ./src/

ENV NODE_ENV=production
CMD ["node", "src/main.js"]
