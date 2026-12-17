---
title: Yindu Arts AI Worker
emoji: 🎨
colorFrom: amber
colorTo: slate
sdk: docker
app_port: 7860
---

# Yindu Arts AI Embedding Worker

Private Hugging Face Space (16 GB RAM CPU Basic, free) running DINOv2 (`facebook/dinov2-small`) and OpenCLIP (`ViT-B-32`) for the Render Free backend.

## Hugging Face Space Secrets
- `WORKER_API_KEY` *(optional extra shared secret, matching `AI_WORKER_API_KEY` on Render)*
- `DINOV2_MODEL` *(default: `facebook/dinov2-small`)*
- `OPENCLIP_MODEL` *(default: `ViT-B-32`)*
- `OPENCLIP_PRETRAINED` *(default: `laion2b_s34b_b79k`)*
