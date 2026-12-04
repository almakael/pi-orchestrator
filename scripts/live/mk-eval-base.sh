#!/bin/sh
set -e
rm -rf "$HOME/repos/eval-base"
mkdir -p "$HOME/repos/eval-base/src"
cd "$HOME/repos/eval-base"
cat > package.json <<'EOF'
{
  "name": "eval-base",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "typecheck": "tsc --noEmit",
    "build": "tsc",
    "test": "npm run -s build && node --test dist/*.test.js"
  },
  "devDependencies": {
    "typescript": "^5.7.0",
    "@types/node": "^22.0.0"
  }
}
EOF
cat > tsconfig.json <<'EOF'
{ "compilerOptions": { "target": "ES2022", "module": "NodeNext", "moduleResolution": "NodeNext", "strict": true, "outDir": "dist" }, "include": ["src"] }
EOF
cat > src/math.ts <<'EOF'
export function double(n: number): number {
  return n * 2;
}
EOF
printf 'node_modules/\ndist/\n.pi/\n' > .gitignore
git init -q
git add -A
git -c user.name=eval -c user.email=eval@localhost commit -qm "eval base"
git branch -M main
npm install --silent >/dev/null 2>&1
echo "base ready: $(git log --oneline -1)"
