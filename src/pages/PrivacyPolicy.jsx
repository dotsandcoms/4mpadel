import React from 'react';
import { Helmet } from 'react-helmet-async';
import { Link } from 'react-router-dom';
import PrivacyPolicyContent from '../components/PrivacyPolicyContent.jsx';

export default function PrivacyPolicy() {
    return (
        <main className="bg-[#F5F6F3] px-6 py-12 text-[#17251E] md:py-20">
            <Helmet>
                <title>Privacy Policy | 4M Padel</title>
                <meta name="description" content="How 4M Padel handles information across its website, mobile apps and Apple Watch companion." />
                <link rel="canonical" href="https://4mpadel.co.za/privacy-policy" />
            </Helmet>
            <article className="mx-auto max-w-3xl">
                <Link to="/" className="text-sm underline underline-offset-4">Back to 4M Padel</Link>
                <h1 className="mt-8 text-3xl font-semibold tracking-tight md:text-5xl">Privacy Policy</h1>
                <PrivacyPolicyContent contactLink={<Link className="underline underline-offset-4" to="/contact">contact page</Link>} />
            </article>
        </main>
    );
}
