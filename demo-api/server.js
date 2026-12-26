const express = require('express')
const { metricsMiddleware, metricsHandler } = require('./metrics')

const app = express()
const PORT = process.env.PORT || 5000

app.use(express.json())
app.use(metricsMiddleware) // đo MỌI request - phải đặt TRƯỚC các route

app.get('/', (req, res) => {
  res.send('Demo API đang chạy 🚀')
})

app.get('/api/hello', (req, res) => {
  res.json({ message: 'Xin chào từ demo API', time: new Date().toISOString() })
})

// Route cố tình chậm 0.1-1 giây - để demo độ trễ p95 trên Grafana
app.get('/api/slow', (req, res) => {
  const delay = 100 + Math.random() * 900
  setTimeout(() => res.json({ delayMs: Math.round(delay) }), delay)
})

// Endpoint cho Prometheus - chỉ gọi nội bộ trong VPS
app.get('/metrics', metricsHandler)

app.listen(PORT, () => console.log('🚀 API chạy tại http://localhost:' + PORT))
