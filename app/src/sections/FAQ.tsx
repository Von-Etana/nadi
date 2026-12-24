import { useEffect, useRef, useState } from 'react';
import { ChevronDown, HelpCircle } from 'lucide-react';

const FAQ = () => {
  const sectionRef = useRef<HTMLDivElement>(null);
  const [openIndex, setOpenIndex] = useState<number | null>(0);

  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('active');
          }
        });
      },
      { threshold: 0.1, rootMargin: '0px 0px -50px 0px' }
    );

    const elements = sectionRef.current?.querySelectorAll('.reveal, .reveal-left, .reveal-right');
    elements?.forEach((el) => observer.observe(el));

    return () => observer.disconnect();
  }, []);

  const faqs = [
    {
      question: 'How do I create an account?',
      answer: 'Select Sign Up, provide your details, and complete the account registration steps. You can then sign in to your Kerma account.',
    },
    {
      question: 'What are the transfer fees?',
      answer: 'Review the amount and any applicable charges shown before confirming a transfer.',
    },
    {
      question: 'How long do transfers take?',
      answer: 'Wallet transfers are recorded in your transaction history. Bank withdrawals may remain pending while the provider confirms their status.',
    },
    {
      question: 'Is my money secure?',
      answer: 'Kerma supports transaction PINs and two-factor authentication. Never share your password, PIN, or verification codes.',
    },
    {
      question: 'Which countries can I send money to?',
      answer: 'Kerma currently supports wallet transfers between registered users and eligible bank withdrawals in Nigeria.',
    },
    {
      question: 'How do I verify my identity?',
      answer: 'Open Settings to provide your identity details and upload a PDF or image of your government-issued ID for review.',
    },
  ];

  const toggleFAQ = (index: number) => {
    setOpenIndex(openIndex === index ? null : index);
  };

  return (
    <section id="faq" ref={sectionRef} className="relative w-full py-20 lg:py-32 bg-white overflow-hidden">
      <div className="relative z-10 w-full px-4 sm:px-6 lg:px-12 xl:px-20">
        <div className="grid lg:grid-cols-2 gap-12 lg:gap-20 items-start">
          {/* Left Side - Illustration & Header */}
          <div className="lg:sticky lg:top-32">
            <span className="inline-block px-4 py-2 rounded-full bg-[#4f46e5]/10 text-[#4f46e5] text-sm font-medium mb-4 reveal">
              FAQ
            </span>
            <h2 className="text-3xl sm:text-4xl lg:text-5xl font-bold text-[#1a1a1a] mb-4 reveal stagger-1">
              Frequently Asked{' '}
              <span className="text-gradient">Questions</span>
            </h2>
            <p className="text-lg text-[#666] mb-8 reveal stagger-2">
              Everything you need to know about Kerma. Cannot find what you are looking for? Contact our support team.
            </p>

            {/* Illustration */}
            <div className="relative hidden lg:block reveal stagger-3">
              <img
                src="/support-illustration.png"
                alt="Customer Support"
                className="w-64 h-64 object-contain animate-float-slow"
              />
              <div className="absolute inset-0 bg-gradient-to-r from-[#4f46e5]/20 to-[#7c3aed]/20 rounded-full blur-3xl -z-10" />
            </div>

            {/* Contact CTA */}
            <div className="mt-8 p-6 rounded-2xl bg-[#f5f5f5] reveal stagger-4">
              <div className="flex items-center gap-4">
                <div className="w-12 h-12 rounded-full bg-[#4f46e5]/10 flex items-center justify-center">
                  <HelpCircle className="w-6 h-6 text-[#4f46e5]" />
                </div>
                <div>
                  <p className="font-semibold text-[#1a1a1a]">Still have questions?</p>
                  <p className="text-sm text-[#666]">Send a support request from your account.</p>
                </div>
              </div>
            </div>
          </div>

          {/* Right Side - FAQ Accordion */}
          <div className="space-y-4">
            {faqs.map((faq, index) => (
              <div
                key={index}
                className="border border-[#e2e2e2] rounded-2xl overflow-hidden hover:border-[#4f46e5]/30 transition-colors reveal-right"
                style={{ transitionDelay: `${index * 0.1}s` }}
              >
                <button
                  onClick={() => toggleFAQ(index)}
                  className="w-full flex items-center justify-between p-6 text-left bg-white hover:bg-[#f5f5f5] transition-colors"
                >
                  <span className="font-semibold text-[#1a1a1a] pr-4">{faq.question}</span>
                  <ChevronDown
                    className={`w-5 h-5 text-[#4f46e5] flex-shrink-0 transition-transform duration-300 ${
                      openIndex === index ? 'rotate-180' : ''
                    }`}
                  />
                </button>
                <div
                  className={`overflow-hidden transition-all duration-300 ${
                    openIndex === index ? 'max-h-96' : 'max-h-0'
                  }`}
                >
                  <div className="p-6 pt-0 text-[#666] leading-relaxed">
                    {faq.answer}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
};

export default FAQ;
