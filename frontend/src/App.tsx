import { useEffect, useState } from 'react'

function App() {
  const [message, setMessage] = useState<string>('')

  useEffect(() => {
    fetch('/api/health')
      .then((res) => res.json())
      .then((data) => setMessage(data.message))
      .catch(() => setMessage('API not reachable'))
  }, [])

  return (
    <div className="min-h-screen flex flex-col items-center justify-center gap-4 bg-zinc-950 text-zinc-100">
      <h1 className="text-4xl font-bold tracking-tight">ILMU Hackathon</h1>
      <p className="text-zinc-400">
        React + Tailwind v4 + FastAPI (uv) scaffold
      </p>
      <p className="rounded-md border border-zinc-800 bg-zinc-900 px-4 py-2 font-mono text-sm">
        API says: {message || '...'}
      </p>
    </div>
  )
}

export default App
