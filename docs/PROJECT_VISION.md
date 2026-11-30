# Project Vision: Stopra

## Core Idea

Stopra is an AI-powered multi-stop route planner designed for everyday errands, city exploration, and small-batch local deliveries in Ho Chi Minh City.

Instead of typing each address one by one into a map, manually figuring out which stop to visit first, and guessing travel times, a user simply writes (or speaks) a single natural sentence such as:

> "Xuất phát từ 79 Tạ Hiện Cát Lái, ghé mua cà phê gần Nhà thờ Đức Bà, giao hàng ở 120 Nguyễn Huệ và 45 Võ Văn Tần, cuối cùng về Landmark 81."

In English: "Start at 79 Tạ Hiện in Cát Lái, stop for coffee near Notre-Dame Cathedral, deliver to 120 Nguyễn Huệ and 45 Võ Văn Tần, then finish at Landmark 81."

Stopra understands the request, resolves every stop to real map coordinates, calculates the fastest visiting order along actual streets, and renders the full route and stop sequence on a mobile-friendly map.

## Problem We Solve

1. **Multi-stop planning is tedious on standard map apps**: Standard consumer maps let users add multiple stops, but they keep the exact order typed by the user instead of finding the shortest visiting sequence.
2. **Vietnamese location input is messy and contextual**: Real users write abbreviations (`q1`, `q2`, `hcm`), omit diacritics, or ask for a category near a landmark (`quán cà phê gần chợ Bến Thành`, meaning a café near Ben Thanh Market) rather than exact street addresses.
3. **LLMs alone cannot plan real routes**: Asking an AI chatbot to order stops causes hallucinated coordinates, wrong distances, and ignorance of one-way streets or river crossings.

## How Stopra Combines AI and Map Services Properly

Stopra enforces a strict division of responsibility:

- **AI handles language**: Uses provider-agnostic external LLM APIs (such as Google Gemini, OpenAI, or Claude, configured via an ordered provider list with per-provider retries) with strict structured output to extract stops, start/end constraints, and search intent from free-form Vietnamese or English text.
- **PostGIS handles location lookup**: Resolves street addresses, fuzzy Vietnamese names, and "category near landmark" queries against OSM and supplementary Overture Places consolidated offline in PostgreSQL. Source identities and original Overture attributes are preserved; tourism content still needs expert verification. See [place data](./PLACE_DATA.md).
- **OSRM handles road routing and optimization**: Solves stop ordering and calculates real road polylines, distances, and travel times from a self-hosted Ho Chi Minh City road graph.
- **Lean, reliable deployment**: Runs all core services via Docker Compose on AWS EC2 (provisioned with AWS CloudFormation) behind a single Cloudflare HTTPS subdomain for seamless mobile PWA access, with Redis caching, observability metrics, and automatic fallback to deterministic Haversine nearest-neighbor routing if OSRM slows down or fails.

## Target Users

- **Independent couriers and small shop shippers**: Quickly ordering 4 to 15 drop-off points from a pasted chat message.
- **Everyday commuters and travelers**: Planning a morning or afternoon with several errands across districts without backtracking.
