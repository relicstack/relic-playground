.PHONY: build wasm examples site start test
build: wasm examples
	./scripts/site.sh
wasm:
	./scripts/wasm.sh
examples:
	./scripts/examples.sh
site:
	./scripts/site.sh
start:
	npm start
test:
	npm test
