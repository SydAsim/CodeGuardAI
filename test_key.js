import { GoogleGenerativeAI } from "@google/generative-ai";
import "dotenv/config";

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
async function test() {
  const models = ["gemini-flash-latest", "gemini-2.0-flash-001", "gemini-2.5-flash", "gemini-1.5-flash"];
  for (const m of models) {
    console.log(`Testing model: ${m}...`);
    try {
      const model = genAI.getGenerativeModel({ model: m });
      const result = await model.generateContent("hi");
      const response = await result.response;
      console.log(`Success ${m}:`, response.text());
    } catch (e) {
      console.error(`Error ${m}:`, e.message);
    }
  }
}
test();
